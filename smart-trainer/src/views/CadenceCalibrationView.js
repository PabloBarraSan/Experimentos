import { colors, spacing, typography, baseStyles } from '../utils/theme.js';
import { button, createElement, div } from '../utils/dom.js';
import { CONNECTION_STATE, checkBluetoothSupport } from '../bluetooth/scanner.js';
import { AudioCueService } from '../game/AudioCueService.js';
import { WakeLockManager } from '../session/WakeLockManager.js';
import { CadenceGearPicker } from '../components/CadenceGearPicker.js';
import { CALIBRATION, gearKey, getCadenceGear, measureCalibration, saveCadenceCalibration } from '../utils/cadenceGears.js';

const RPM_OPTIONS = [60, 65, 70, 80];

/** Calibra la cadencia de la marcha puesta: se pedalea al ritmo de un metrónomo y se compara con lo que manda el rodillo. */
export function CadenceCalibrationView({ state, subscribeToState, onBack }) {
    const manager = state.bluetoothManager;
    const wakeLock = new WakeLockManager();
    const audio = new AudioCueService({ vibrationEnabled: false, volume: 1 });
    const log = []; // Datos en bruto de cada intento, para el informe.
    let run = null;
    let rpm = 65;

    const text = (value) => createElement('p', { text: value, styles: { margin: 0, color: colors.textMuted, lineHeight: 1.5 } });
    const isConnected = () => state.connectionState === CONNECTION_STATE.CONNECTED;
    const isBusy = () => [CONNECTION_STATE.SCANNING, CONNECTION_STATE.CONNECTING, CONNECTION_STATE.CONNECTING_GATT].includes(state.connectionState);
    const bluetoothSupported = checkBluetoothSupport().supported && Boolean(manager);

    const live = createElement('strong', { text: '— rpm', styles: { fontSize: typography.sizes.xl } });
    const liveRaw = createElement('span', { text: 'Conecta el rodillo y pedalea', styles: { color: colors.textMuted, fontSize: typography.sizes.sm } });
    const beat = div({ attrs: { 'aria-hidden': 'true' }, styles: { width: '64px', height: '64px', borderRadius: '50%', border: `3px solid ${colors.primary}`, transition: 'background-color .12s' } });
    const status = createElement('strong', { text: '', attrs: { role: 'status', 'data-cadence-status': 'true' }, styles: { lineHeight: 1.4 } });
    const picker = CadenceGearPicker({ onChange: () => sync() });

    const rpmButtons = RPM_OPTIONS.map((value) => button({
        text: `${value}`,
        attrs: { type: 'button', 'aria-label': `${value} vueltas por minuto` },
        styles: secondary(),
        events: { click: () => { rpm = value; sync(); } },
    }));
    const connectButton = button({ text: 'Conectar rodillo', styles: primary(), events: { click: () => { state.bluetoothError = null; manager?.scan().catch(() => {}); } } });
    const startButton = button({ text: 'Empezar', attrs: { 'data-cadence-start': 'true' }, styles: primary(), events: { click: start } });
    const stopButton = button({ text: 'Parar', styles: { ...secondary(), minHeight: '54px' }, events: { click: () => finish('Calibración parada. No se ha guardado nada.') } });
    const downloadButton = button({ text: 'Descargar datos', styles: { ...secondary(), display: 'none' }, events: { click: download } });

    const card = (...children) => div({ styles: { ...baseStyles.card, display: 'grid', gap: spacing.sm }, children });
    const container = div({
        attrs: { 'data-view': 'cadence' },
        styles: { padding: spacing.lg, maxWidth: '620px', margin: '0 auto', display: 'grid', gap: spacing.md },
        children: [
            button({ text: '← Volver', styles: { ...secondary(), justifySelf: 'start' }, events: { click: () => { stopTimers(); onBack(); } } }),
            createElement('h1', { text: 'Calibrar cadencia', styles: { margin: 0, fontFamily: typography.fontDisplay } }),
            text('El D100 no mide tus piernas: calcula las rpm con la velocidad del volante, y por eso cambian con la marcha. Aquí se corrige en menos de medio minuto.'),
            card(createElement('strong', { text: '1. ¿Qué marcha llevas puesta?' }), picker, text('Los dientes suelen venir grabados en el plato y en el piñón. Con una marcha calibrada, las demás se calculan solas.')),
            card(
                createElement('strong', { text: '2. Pedalea al ritmo del pitido' }),
                text('Cada pitido, el mismo pie abajo: una vuelta completa por pitido.'),
                div({ styles: { display: 'flex', gap: spacing.sm, flexWrap: 'wrap', alignItems: 'center' }, children: [...rpmButtons, createElement('span', { text: 'rpm', styles: { color: colors.textMuted } })] }),
                div({ styles: { display: 'flex', gap: spacing.md, alignItems: 'center' }, children: [beat, div({ styles: { display: 'grid' }, children: [live, liveRaw] })] }),
                status, connectButton, startButton, stopButton,
            ),
            downloadButton,
        ],
    });

    function sync() {
        const connected = isConnected();
        const { gear } = getCadenceGear();
        connectButton.style.display = connected || run ? 'none' : '';
        connectButton.disabled = !bluetoothSupported || isBusy();
        connectButton.textContent = isBusy() ? 'Conectando…' : 'Conectar rodillo';
        startButton.style.display = connected && !run ? '' : 'none';
        startButton.disabled = !gearKey(gear);
        startButton.style.opacity = gearKey(gear) ? 1 : .5;
        startButton.textContent = gearKey(gear) ? `Calibrar ${gearKey(gear)} a ${rpm} rpm` : 'Elige antes plato y piñón';
        stopButton.style.display = run ? '' : 'none';
        picker.setDisabled(Boolean(run));
        rpmButtons.forEach((element, i) => {
            const active = RPM_OPTIONS[i] === rpm;
            element.disabled = Boolean(run);
            element.setAttribute('aria-pressed', String(active));
            element.style.borderColor = active ? colors.primary : colors.border;
        });
        if (!bluetoothSupported) status.textContent = 'Este navegador no admite Bluetooth (usa Chrome).';
        if (run && !connected) finish('Se ha cortado el rodillo. Repite cuando vuelva a conectar.');
    }

    function start() {
        const { gear } = getCadenceGear();
        if (run || !isConnected() || !gearKey(gear)) return;
        const startedAt = Date.now();
        run = { gear, rpm, startedAt, samples: [] };
        audio.unlock();
        const tick = () => {
            audio.cue('good');
            beat.style.backgroundColor = colors.primary;
            run.flash = setTimeout(() => { beat.style.backgroundColor = 'transparent'; }, 140);
        };
        run.metronome = setInterval(tick, 60000 / rpm);
        run.clock = setInterval(progress, 250);
        tick();
        progress();
        wakeLock.acquire()?.catch?.(() => {});
        sync();
    }

    function progress() {
        const elapsed = Date.now() - run.startedAt;
        const total = CALIBRATION.settleMs + CALIBRATION.measureMs;
        if (elapsed >= total) return complete();
        status.textContent = elapsed < CALIBRATION.settleMs
            ? `Coge el ritmo · ${Math.ceil((CALIBRATION.settleMs - elapsed) / 1000)} s`
            : `Midiendo, mantén el ritmo · ${Math.ceil((total - elapsed) / 1000)} s`;
    }

    function complete() {
        const { gear, samples, rpm: real, startedAt } = run;
        const measured = samples.filter((s) => s.at - startedAt >= CALIBRATION.settleMs);
        const result = measureCalibration(measured, real);
        log.push({ gear: gearKey(gear), rpm: real, startedAt, result, samples });
        downloadButton.style.display = '';
        if (!result.ok) return finish(result.reason);
        saveCadenceCalibration(gear, { ...result, rpm: real });
        finish(`Listo: el rodillo marcaba ${result.raw} rpm e ibas a ${real}. Ya está corregido para la marcha ${gearKey(gear)}.`);
    }

    function stopTimers() {
        if (!run) return;
        clearInterval(run.metronome);
        clearInterval(run.clock);
        clearTimeout(run.flash);
        beat.style.backgroundColor = 'transparent';
        run = null;
        wakeLock.release()?.catch?.(() => {});
    }

    function finish(message) {
        stopTimers();
        status.textContent = message;
        picker.refresh();
        sync();
    }

    function download() {
        const { gear, calibrations } = getCadenceGear();
        const report = { date: new Date().toISOString(), device: state.deviceName || null, gear, calibrations, attempts: log };
        const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `smart-trainer-cadencia-${report.date.slice(0, 10)}.json`;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    const unsubscribeLive = manager?.subscribeTelemetry?.((data) => {
        if (!Number.isFinite(data.cadenceRaw)) return;
        run?.samples.push({ at: Date.now(), raw: data.cadenceRaw, speed: data.speed, power: data.power });
        live.textContent = `${Math.round(data.cadence)} rpm`;
        liveRaw.textContent = `El rodillo manda ${Math.round(data.cadenceRaw)} rpm`;
    });
    const unsubscribeState = subscribeToState?.(sync);
    sync();

    container.cleanup = () => {
        unsubscribeLive?.();
        unsubscribeState?.();
        stopTimers();
        audio.destroy();
    };
    return container;
}

function primary() {
    return { ...baseStyles.button, width: '100%', minHeight: '54px', backgroundColor: colors.primary, color: '#fff', border: 'none', borderRadius: '14px', fontWeight: 700, cursor: 'pointer' };
}

function secondary() {
    return { ...baseStyles.button, backgroundColor: 'transparent', color: colors.text, border: `1px solid ${colors.border}`, borderRadius: '14px', padding: '10px 14px', cursor: 'pointer' };
}
