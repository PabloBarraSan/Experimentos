import { loadSettings, updateSettings } from '../storage/settings.js';

/**
 * Cadencia por marcha. El D100 no mide las bielas: manda siempre 4,61 rpm por cada km/h del volante
 * (medido en 5 sesiones, correlación ≥ 0,999), así que solo acierta con un desarrollo de unos 1,72.
 * El factor real es inversamente proporcional a plato/piñón: medida una marcha, salen las demás.
 */
export const RAW_RPM_PER_KMH = 4.614;
// Si el volante equivale a una rueda de 2,105 m, esa constante supone este desarrollo. Solo sirve de estimación.
export const ASSUMED_RATIO = 1000 / 60 / 2.105 / RAW_RPM_PER_KMH;

export const CHAINRINGS = [22, 24, 26, 28, 30, 32, 34, 36, 38, 39, 40, 42, 44, 46, 48, 50, 52, 53, 54];
export const SPROCKETS = [10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 30, 32, 34, 36, 39, 42, 46, 50, 51, 52];
export const CALIBRATION = { settleMs: 8000, measureMs: 15000, minSamples: 10, maxSpread: 0.15 };

export const gearKey = (gear) => (gear?.chainring > 0 && gear?.sprocket > 0 ? `${gear.chainring}x${gear.sprocket}` : null);
const ratioOf = (gear) => gear.chainring / gear.sprocket;
const round3 = (value) => Math.round(value * 1000) / 1000;
const isValidScale = (value) => value > 0.2 && value < 3;

/** @returns {{ scale: number, source: 'none'|'measured'|'derived'|'estimated', from?: string }} */
export function scaleForGear(gear, calibrations = {}) {
    const key = gearKey(gear);
    if (!key) return { scale: 1, source: 'none' };
    if (isValidScale(calibrations[key]?.scale)) return { scale: calibrations[key].scale, source: 'measured' };
    const latest = Object.entries(calibrations)
        .filter(([, entry]) => isValidScale(entry?.scale))
        .sort((a, b) => b[1].at - a[1].at)[0];
    if (latest) {
        const [chainring, sprocket] = latest[0].split('x').map(Number);
        return { scale: round3(latest[1].scale * (chainring / sprocket) / ratioOf(gear)), source: 'derived', from: latest[0] };
    }
    return { scale: round3(ASSUMED_RATIO / ratioOf(gear)), source: 'estimated' };
}

/** Compara lo que marcó el rodillo con el ritmo del metrónomo. */
export function measureCalibration(samples, realRpm, config = CALIBRATION) {
    const raw = samples.map((s) => s.raw).filter((value) => value > 0).sort((a, b) => a - b);
    if (raw.length < config.minSamples) return { ok: false, reason: 'No han llegado bastantes datos. Repite sin dejar de pedalear.' };
    const at = (share) => raw[Math.min(raw.length - 1, Math.floor(raw.length * share))];
    const median = at(0.5);
    if ((at(0.9) - at(0.1)) / median > config.maxSpread) return { ok: false, reason: 'El ritmo ha variado demasiado. Repite siguiendo el pitido.' };
    const scale = round3(realRpm / median);
    if (!isValidScale(scale)) return { ok: false, reason: `El rodillo marcaba ${median} rpm, demasiado lejos del pitido. Revisa que des una vuelta completa por pitido.` };
    return { ok: true, scale, raw: median, samples: raw.length };
}

export function getCadenceGear() {
    const { gear, cadenceCalibrations, cadenceScale } = loadSettings().trainer;
    return { gear, calibrations: cadenceCalibrations || {}, activeScale: cadenceScale, ...scaleForGear(gear, cadenceCalibrations) };
}

/** Elige la marcha puesta y aplica su factor (el que lee el Bluetooth). */
export function setCadenceGear(gear) {
    const valid = gearKey(gear) ? { chainring: gear.chainring, sprocket: gear.sprocket } : null;
    const { scale } = scaleForGear(valid, loadSettings().trainer.cadenceCalibrations);
    updateSettings({ trainer: { gear: valid, cadenceScale: scale } });
    return getCadenceGear();
}

export function saveCadenceCalibration(gear, { scale, raw, samples, rpm, at = Date.now() }) {
    updateSettings({ trainer: { cadenceCalibrations: { [gearKey(gear)]: { scale, raw, samples, rpm, at } } } });
    return setCadenceGear(gear);
}

export function describeCadenceGear({ gear, source, scale, from }) {
    const factor = scale.toFixed(2).replace('.', ',');
    if (source === 'measured') return `Marcha ${gearKey(gear)} calibrada (×${factor}).`;
    if (source === 'derived') return `Calculada a partir de la marcha ${from} que calibraste (×${factor}).`;
    if (source === 'estimated') return `Estimada por los dientes, sin calibrar (×${factor}).`;
    return 'Sin marcha elegida: la cadencia del D100 puede salir muy alta.';
}
