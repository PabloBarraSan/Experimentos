/** Detalle de una sesión del historial: cifras, gráfica, series contra tu día parecido, zonas y acciones. */

import { button, createElement, div, icon } from '../utils/dom.js';
import { deleteSession, exportToCSV, exportToTCX, getSession, withIntegratedDistance } from '../storage/sessions.js';
import { forgetSession } from '../sync/TrainingAppSync.js';
import { compareSeries, pickRival, seriesRecord, shortDate, summarizeSeries } from '../game/RivalService.js';
import { LIMITERS } from '../components/SessionFeedbackPanel.js';
import { ZONE_COLORS } from '../components/WorkoutProfile.js';
import { createEffortChart } from './effortChart.js';
import { clockText, spanText } from './historyData.js';

const EXPORTS = {
    TCX: { build: exportToTCX, type: 'application/vnd.garmin.tcx+xml' },
    CSV: { build: exportToCSV, type: 'text/csv' },
};

function download(session, format) {
    const { build, type } = EXPORTS[format];
    const url = URL.createObjectURL(new Blob([build(session)], { type }));
    createElement('a', { attrs: { href: url, download: `session_${new Date(session.date).toISOString().slice(0, 10)}.${format.toLowerCase()}` } }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function figure(value, unit, label) {
    return div({ children: [
        createElement('strong', { text: value, children: unit ? [createElement('small', { text: ` ${unit}` })] : [] }),
        createElement('span', { text: label }),
    ] });
}

function figures(session) {
    const { metrics } = session;
    const distance = withIntegratedDistance(session).metrics.distance || 0;
    return div({ className: 'hs-figures', children: [
        figure(clockText(session.duration), '', 'Duración'),
        figure(String(Math.round(metrics.power?.avg || 0)), 'W', 'Potencia media'),
        metrics.power?.normalized > 0 ? figure(String(Math.round(metrics.power.normalized)), 'W', 'Normalizada') : null,
        metrics.heartRate?.avg > 0 ? figure(String(Math.round(metrics.heartRate.avg)), 'lpm', `Pulso medio${metrics.heartRate.max ? ` · máx. ${Math.round(metrics.heartRate.max)}` : ''}`) : null,
        figure(String(Math.round(metrics.intensity?.tss || 0)), 'TSS', 'Carga'),
        distance > 0 ? figure((distance / 1000).toFixed(1).replace('.', ','), 'km', 'Distancia') : null,
    ] });
}

function section(title, ...children) {
    return createElement('section', { className: 'hs-section', children: [createElement('h3', { text: title }), ...children] });
}

/** Tus series y, si hubo antes un día parecido, cuánto cambió cada una. */
function seriesSection(session, history) {
    const series = summarizeSeries(session.dataPoints, Number(session.ftp) || 200);
    if (!series.length) return null;
    const when = new Date(session.date).getTime();
    const earlier = history.filter((item) => item.id !== session.id && new Date(item.date).getTime() < when);
    const plan = series.filter((item) => !item.free).map((item) => ({ blockIndex: item.blockIndex, duration: item.seconds, watts: item.watts }));
    const rival = pickRival(plan, earlier, Number(session.ftp) || 200, when);
    const past = earlier.flatMap((item) => item.series);
    return section(series.length === 1 ? 'Tu serie' : 'Tus series',
        rival ? createElement('p', { className: 'hs-section-note', text: `Comparadas con las del ${shortDate(rival.date)}, tu día anterior más parecido.` }) : null,
        createElement('ol', { className: 'hs-series', children: series.map((item, index) => {
            const before = rival?.series.get(item.blockIndex);
            const record = seriesRecord(item, past);
            return createElement('li', { children: [
                createElement('span', { className: 'hs-series-number', text: String(index + 1) }),
                createElement('span', { text: clockText(item.seconds) }),
                createElement('strong', { text: `${Math.round(item.watts)} W` }),
                createElement('span', { text: item.heartRate ? `${Math.round(item.heartRate)} lpm` : '' }),
                createElement('em', { text: before ? compareSeries(item, before) : '' }),
                record ? createElement('b', { text: record === 'power' ? 'Récord de vatios' : 'Récord de pulso' }) : null,
            ] });
        }) }));
}

function zonesSection(zones = {}) {
    const seconds = ZONE_COLORS.map(({ key }) => (zones[key] || 0) + (key === 'z6' ? zones.z7 || 0 : 0));
    const total = seconds.reduce((sum, value) => sum + value, 0);
    if (!total) return null;
    const longest = Math.max(...seconds);
    return section('Tiempo en cada zona', createElement('ul', { className: 'hs-zones', children: ZONE_COLORS.map((zone, index) => createElement('li', { children: [
        createElement('span', { text: zone.label }),
        div({ className: 'hs-zone-track', children: [div({ styles: { width: `${(seconds[index] / longest) * 100}%`, background: zone.color } })] }),
        createElement('strong', { text: seconds[index] ? clockText(seconds[index]) : '–' }),
    ] })) }));
}

function feedbackSection(feedback) {
    if (!feedback?.rpe) return null;
    const limiter = LIMITERS.find((item) => item.id === feedback.limiter)?.label;
    return section('Cómo te sentiste',
        createElement('p', { className: 'hs-feel', children: [
            createElement('strong', { text: `${feedback.rpe}/10` }),
            createElement('span', { text: limiter ? `de esfuerzo · ${limiter}` : 'de esfuerzo' }),
        ] }),
        feedback.note ? createElement('p', { className: 'hs-feel-note', text: feedback.note }) : null);
}

function actions(session, { onRepeat, onDeleted }) {
    const status = createElement('p', { className: 'hs-status', attrs: { role: 'status' } });
    const ask = div({ className: 'hs-confirm', attrs: { hidden: true } });
    const remove = button({ text: 'Eliminar', className: 'hp-link', attrs: { type: 'button' }, events: { click: () => setAsking(true) } });
    const cancel = button({ text: 'Cancelar', className: 'hp-btn', attrs: { type: 'button' }, events: { click: () => setAsking(false) } });
    const confirmed = button({ text: 'Sí, eliminar', className: 'hp-btn hs-danger', attrs: { type: 'button' }, events: { click: async () => {
        confirmed.disabled = true;
        try {
            await deleteSession(session.id);
            await forgetSession(session);
            onDeleted();
        } catch (error) {
            console.error('Error eliminando sesión:', error);
            confirmed.disabled = false;
            status.textContent = 'No se pudo eliminar la sesión. Vuelve a intentarlo.';
        }
    } } });
    ask.append(createElement('span', { text: '¿Eliminar esta sesión? No se puede deshacer.' }), cancel, confirmed);
    function setAsking(asking) {
        ask.hidden = !asking;
        row.hidden = asking;
        status.textContent = '';
        (asking ? cancel : remove).focus();
    }
    const row = div({ className: 'hs-actions', children: [
        onRepeat ? button({ text: 'Repetir este entreno', className: 'hp-btn hp-btn--ember', attrs: { type: 'button' }, events: { click: onRepeat } }) : null,
        ...Object.keys(EXPORTS).map((format) => button({
            className: 'hp-btn', attrs: { type: 'button', 'aria-label': `Exportar en ${format}` },
            children: [icon('download', 17), createElement('span', { text: format })],
            events: { click: () => download(session, format) },
        })),
        remove,
    ] });
    return createElement('footer', { className: 'hs-foot', children: [row, ask, status] });
}

/**
 * Abre el detalle dentro de `host`; al quitar la pantalla se va con ella.
 * @param {Object} options
 * @param {HTMLElement} options.host
 * @param {Object} options.item ficha de summarizeForHistory
 * @param {() => Promise<Array>} options.loadHistory resúmenes de summarizeSession, para comparar las series
 * @param {(() => void)|null} options.onRepeat
 * @param {() => void} options.onDeleted
 */
export function openSessionDetail({ host, item, loadHistory, onRepeat, onDeleted }) {
    const body = div({ className: 'hs-sheet-body', children: [div({ className: 'hs-sheet-wait' })] });
    const close = button({ className: 'hp-btn hs-close', attrs: { type: 'button', 'aria-label': 'Cerrar' }, children: [icon('x', 20)], events: { click: () => dialog.close() } });
    const date = item.date.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    const time = item.date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
    const dialog = createElement('dialog', {
        className: 'hs-sheet',
        attrs: { 'aria-labelledby': 'hs-sheet-title' },
        children: [
            createElement('header', { className: 'hs-sheet-head', children: [
                div({ children: [
                    createElement('p', { text: `${date}, ${time}${item.demo ? ' · Demo' : ''}${item.abandoned ? ' · Sin terminar' : ''}` }),
                    createElement('h2', { text: item.name, attrs: { id: 'hs-sheet-title' } }),
                ] }),
                close,
            ] }),
            body,
        ],
        events: {
            close: () => dialog.remove(),
            click: (event) => { if (event.target === dialog) dialog.close(); },
        },
    });
    host.append(dialog);
    dialog.showModal();

    getSession(item.id).then((session) => {
        if (!session) throw new Error('La sesión ya no existe');
        const slot = div({ className: 'hs-slot' });
        const chart = createEffortChart(session);
        body.replaceChildren(...[
            figures(session),
            chart || createElement('p', { className: 'hs-section-note', text: `Sesión de ${spanText(session.duration)} sin datos suficientes para dibujar la gráfica.` }),
            slot,
            div({ className: 'hs-pair', children: [zonesSection(session.metrics.zones), feedbackSection(session.feedback)] }),
            actions(session, { onRepeat, onDeleted: () => { dialog.close(); onDeleted(); } }),
        ]);
        const fill = (history) => slot.replaceChildren(...[seriesSection(session, history)].filter(Boolean));
        fill([]);
        if (!item.demo) loadHistory().then(fill).catch((error) => console.warn('Sin historial para comparar:', error));
    }).catch((error) => {
        console.error('Error abriendo la sesión:', error);
        body.replaceChildren(createElement('p', { className: 'hs-section-note', text: 'No se pudo abrir esta sesión. Ciérrala y vuelve a intentarlo.' }));
    });
}
