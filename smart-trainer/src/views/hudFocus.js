/**
 * hudFocus - Panel principal de la expedición: lo que hace falta mirar en cada momento, legible desde la bici.
 *
 * En esfuerzo enseña potencia frente al objetivo, tiempo del bloque y pulso. En el descanso la potencia cede su sitio
 * a lo que viene después.
 */

import { createElement, div, formatTime } from '../utils/dom.js';
import { BLOCK_TYPES } from '../workouts/model.js';

/** Margen alrededor del objetivo que cuenta como «en rango». */
export const TARGET_MARGIN = 0.05;
const LEAVE_MARGIN = 0.065; // para salir hace falta pasarse algo más: en el límite el aviso no parpadea
const SETTLE_SECONDS = 8;   // al cambiar de bloque la potencia tarda en llegar
const WARNING_SECONDS = 10;
const PREVIEW_SECONDS = 30;
const TREND_SECONDS = 20;

const STATUS = {
    low: { text: '↓ Por debajo', tone: 'warn' },
    on: { text: '✓ En rango', tone: 'ok' },
    high: { text: '↑ Por encima', tone: 'warn' },
    settling: { text: 'Ajustando', tone: '' },
    free: { text: 'Ritmo libre', tone: '' },
};

const BLOCK_NAMES = {
    [BLOCK_TYPES.WARMUP]: 'Calentamiento',
    [BLOCK_TYPES.COOLDOWN]: 'Vuelta a la calma',
    [BLOCK_TYPES.REST]: 'Descanso',
};

/** 'low' | 'on' | 'high' según el objetivo; `previous` es el estado anterior. */
export function powerStatus(power, target, blockElapsed = Infinity, previous = null) {
    if (!(target > 0)) return 'free';
    if (blockElapsed <= SETTLE_SECONDS) return 'settling';
    const deviation = (power - target) / target;
    const margin = previous === 'on' ? LEAVE_MARGIN : TARGET_MARGIN;
    if (Math.abs(deviation) <= margin) return 'on';
    return deviation < 0 ? 'low' : 'high';
}

/** Nombre del bloque: «Serie 2 de 3» si es una serie (`series` sale de workoutSeries) o su tipo. */
export function blockTitle(block, index, series) {
    const item = series.find((candidate) => candidate.blockIndex === index);
    if (item) return item.total > 1 ? `Serie ${item.number} de ${item.total}` : 'Tu serie';
    return BLOCK_NAMES[block.type] || block.name || 'Ritmo';
}

/**
 * Si toca enseñar lo que viene (descanso, o los últimos segundos antes de una serie) y si hay que avisar de que
 * empieza ya. `isSeries` lo marca el plan: hay calentamientos guardados como rampa.
 */
export function focusState({ block, next, remaining }) {
    if (!block || !next) return { showNext: false, warn: false };
    const seriesAhead = !block.isSeries && Boolean(next.isSeries);
    return {
        showNext: block.type === BLOCK_TYPES.REST || (seriesAhead && remaining <= PREVIEW_SECONDS),
        warn: seriesAhead && remaining <= WARNING_SECONDS,
    };
}

/** Reloj sin cero delante, como se lee de lejos: 7:42, 1:05:00. */
export function clock(seconds) {
    return formatTime(Math.max(0, Math.ceil(seconds))).replace(/^0(?=\d)/, '');
}

function createCell(name) {
    const header = createElement('span', { className: 'hud-focus__label' });
    const value = createElement('strong', { className: 'hud-focus__value' });
    const unit = createElement('span', { className: 'hud-focus__unit' });
    const footer = createElement('span', { className: 'hud-focus__foot' });
    const icon = createElement('span', { className: 'hud-heart', attrs: { 'aria-hidden': 'true' }, styles: { display: 'none' } });
    const element = div({
        className: `hud-focus__cell hud-focus__cell--${name}`,
        children: [
            div({ className: 'hud-focus__head', children: [icon, header] }),
            div({ className: 'hud-focus__row', children: [value, unit] }),
            footer,
        ],
    });
    const write = (node, text) => { if (node.textContent !== text) node.textContent = text; };
    return {
        element,
        icon,
        set({ label, text, units = '', foot = '', tone = '' }) {
            write(header, label);
            write(value, text);
            write(unit, units);
            write(footer, foot);
            element.dataset.tone = tone;
        },
    };
}

export function createFocusPanel() {
    const main = createCell('main');
    const time = createCell('time');
    const pulse = createCell('pulse');
    const progress = div({ className: 'hud-focus__progress', styles: { transform: 'scaleX(0)' } });
    const element = div({
        className: 'hud-panel hud-focus',
        attrs: { 'data-focus': 'effort' },
        children: [main.element, time.element, pulse.element, div({ className: 'hud-focus__track', children: [progress] })],
    });

    // { block, title, target, remaining, elapsed, sessionRemaining, power, zone, next, heartRate, heartNote }
    const data = { remaining: 0, elapsed: 0, sessionRemaining: 0, power: 0, target: 0, heartRate: null };
    let status = null;
    let hadHeartRate = false;
    const pulses = []; // { at, value } para la tendencia en el descanso

    function render() {
        const { block, next, remaining } = data;
        const { showNext, warn } = focusState({ block, next, remaining });
        element.dataset.focus = showNext ? 'next' : 'effort';
        status = powerStatus(data.power, data.target, data.elapsed, status);

        if (showNext) {
            main.set({
                label: `Siguiente · ${next.title}`,
                text: next.watts ? String(next.watts) : 'Libre',
                units: next.watts ? 'W' : '',
                foot: `Durante ${clock(next.duration)}`,
            });
        } else {
            const { text, tone } = STATUS[status];
            main.set({
                label: `${data.target > 0 ? `Objetivo ${Math.round(data.target)} W` : 'Potencia'}${data.zone ? ` · ${data.zone}` : ''}`,
                text: String(Math.round(data.power)),
                units: 'W',
                foot: text,
                tone,
            });
        }

        time.set({
            label: warn ? 'Prepárate' : data.title || 'Preparando',
            text: clock(remaining),
            foot: 'Tiempo restante',
            tone: warn ? 'warn' : '',
        });

        const end = clock(data.sessionRemaining);
        if (hadHeartRate) {
            pulse.icon.style.display = '';
            pulse.set({
                label: 'Pulso',
                text: data.heartRate ? String(Math.round(data.heartRate)) : '--',
                units: showNext && data.heartRate && falling() ? 'lpm ↓' : 'lpm',
                foot: data.heartRate ? `Fin en ${end}` : data.heartNote || 'Sin pulso',
            });
        } else {
            // Sin pulsómetro el hueco sirve para el tiempo que queda de sesión.
            pulse.icon.style.display = 'none';
            pulse.set({ label: 'Sesión', text: end, foot: 'Para acabar' });
        }

        const total = data.elapsed + remaining;
        progress.style.transform = `scaleX(${total > 0 ? Math.min(1, data.elapsed / total) : 0})`;
    }

    function falling() {
        return pulses.length > 1 && pulses[0].value - pulses[pulses.length - 1].value >= 3;
    }

    render();
    return {
        element,
        update(changes) {
            Object.assign(data, changes);
            if (changes.heartRate > 0) {
                hadHeartRate = true;
                const now = Date.now();
                if (!pulses.length || now - pulses[pulses.length - 1].at >= 1000) pulses.push({ at: now, value: changes.heartRate });
                while (pulses.length && now - pulses[0].at > TREND_SECONDS * 1000) pulses.shift();
                pulse.icon.style.animationPlayState = 'running';
                pulse.icon.style.animationDuration = `${(60 / Math.max(40, changes.heartRate)).toFixed(2)}s`;
            } else if ('heartRate' in changes) {
                pulses.length = 0;
                pulse.icon.style.animationPlayState = 'paused';
            }
            render();
        },
    };
}

/** Resultado de la serie recién hecha; se queda durante el descanso. */
export function createSeriesCard() {
    const title = createElement('span', { className: 'hud-focus__label' });
    const value = createElement('strong', { className: 'hud-series__value' });
    const versus = createElement('span', { className: 'hud-series__versus' });
    const detail = createElement('span', { className: 'hud-focus__foot' });
    const element = div({
        className: 'hud-panel hud-series',
        attrs: { role: 'status', hidden: '' },
        children: [title, value, versus, detail],
    });
    return {
        element,
        /** `outcome`: { text, record } con la comparación con otro día. */
        show(name, lap, outcome = null) {
            title.textContent = outcome?.record ? '¡Récord!' : `${name} · media`;
            element.classList.toggle('is-record', Boolean(outcome?.record));
            versus.textContent = outcome?.text || '';
            versus.hidden = !outcome?.text;
            value.textContent = `${lap.avgPower} W`;
            detail.textContent = lap.zonePercent == null ? '' : `${lap.zonePercent} % en rango`;
            element.hidden = false;
        },
        hide() { element.hidden = true; },
        get visible() { return !element.hidden; },
    };
}
