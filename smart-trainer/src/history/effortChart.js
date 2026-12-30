/**
 * effortChart - El esfuerzo real dibujado como la cordillera de la portada: altura y color dicen la potencia (% del FTP).
 */

import { zoneForPercent } from '../components/WorkoutProfile.js';
import { createElement, div } from '../utils/dom.js';
import { bucketSamples, clockText } from './historyData.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const WIDTH = 1000;
const DETAIL_POINTS = 320;

function svg(tag, attrs = {}) {
    const element = document.createElementNS(SVG_NS, tag);
    Object.entries(attrs).forEach(([key, value]) => element.setAttribute(key, String(value)));
    return element;
}

/** Un trazo por zona, no uno por tramo: con decenas de sesiones en pantalla son diez veces menos elementos. */
function mountains(powers, ftp, maxWatts, height) {
    const width = WIDTH / powers.length;
    const byColor = new Map();
    for (let from = 0; from < powers.length;) {
        const { color } = zoneForPercent((powers[from] / ftp) * 100);
        let to = from;
        let path = `M${(from * width).toFixed(1)} ${height}`;
        while (to < powers.length && zoneForPercent((powers[to] / ftp) * 100).color === color) {
            const y = (height - (Math.min(powers[to], maxWatts) / maxWatts) * height).toFixed(1);
            path += `V${y}H${((to + 1) * width).toFixed(1)}`;
            to += 1;
        }
        byColor.set(color, `${byColor.get(color) || ''}${path}V${height}Z`);
        from = to;
    }
    return [...byColor].map(([fill, d]) => svg('path', { d, fill }));
}

/** Silueta de una sesión para la lista. */
export function createSilhouette(powers, ftp) {
    const root = svg('svg', { viewBox: `0 0 ${WIDTH} 100`, preserveAspectRatio: 'none', class: 'hs-silhouette', 'aria-hidden': 'true' });
    if (powers.length) root.append(...mountains(powers, ftp, Math.max(ftp * 1.3, ...powers), 100));
    return root;
}

function timeTicks(seconds) {
    const step = [60, 120, 300, 600, 900, 1200, 1800, 3600, 7200].find((candidate) => seconds / candidate <= 7) || 14400;
    // La última marca no se pinta si va pegada al final.
    return Array.from({ length: Math.floor((seconds * 0.97) / step) + 1 }, (_, index) => index * step);
}

/** Línea partida donde no hay datos. */
function linePath(values, yOf) {
    const width = WIDTH / values.length;
    let pen = false;
    return values.map((value, index) => {
        if (value == null) {
            pen = false;
            return '';
        }
        const command = `${pen ? 'L' : 'M'}${((index + 0.5) * width).toFixed(1)} ${yOf(value).toFixed(1)}`;
        pen = true;
        return command;
    }).join('');
}

/** Gráfica del detalle: potencia con su objetivo y, debajo y con su propia escala, el pulso. Un cursor recorre las dos. */
export function createEffortChart(session) {
    const ftp = Number(session.ftp) || 200;
    const { seconds, step, buckets } = bucketSamples(session.dataPoints, DETAIL_POINTS);
    if (buckets.length < 5) return null;
    const powers = buckets.map((bucket) => bucket?.power ?? 0);
    const targets = buckets.map((bucket) => bucket?.target ?? null);
    const beats = buckets.map((bucket) => bucket?.heartRate ?? null);
    const maxWatts = Math.max(ftp * 1.3, ...powers, ...targets.map((value) => value || 0)) * 1.04;
    const known = beats.filter((value) => value != null);
    const hasPulse = known.length > 4;
    const hasTarget = targets.some((value) => value != null);

    const plot = (height, className, label) => svg('svg', { viewBox: `0 0 ${WIDTH} ${height}`, preserveAspectRatio: 'none', class: className, role: 'img', 'aria-label': label });
    const power = plot(200, 'hs-plot-power', 'Potencia durante la sesión');
    power.append(...mountains(powers, ftp, maxWatts, 200));
    if (hasTarget) {
        power.append(svg('path', { d: linePath(targets, (value) => 200 - (value / maxWatts) * 200), class: 'hs-target' }));
    }
    const ftpLine = div({ className: 'hp-profile-ftp', styles: { bottom: `${(ftp / maxWatts) * 100}%` }, children: [createElement('span', { text: `FTP ${ftp} W` })] });
    const areas = [div({ className: 'hs-plot', children: [power, ftpLine] })];

    if (hasPulse) {
        const low = Math.floor(Math.min(...known) / 10) * 10;
        const high = Math.max(low + 20, Math.ceil(Math.max(...known) / 10) * 10);
        const pulse = plot(100, 'hs-plot-pulse', 'Pulso durante la sesión');
        pulse.append(svg('path', { d: linePath(beats, (value) => 100 - ((value - low) / (high - low)) * 100), class: 'hs-pulse' }));
        areas.push(div({ className: 'hs-plot hs-plot--pulse', children: [
            pulse,
            createElement('span', { text: `${high} lpm`, className: 'hs-scale hs-scale--top' }),
            createElement('span', { text: String(low), className: 'hs-scale' }),
        ] }));
    }

    const cursor = div({ className: 'hs-cursor' });
    const time = createElement('span');
    const readout = div({ className: 'hs-readout' });
    const tip = div({ className: 'hs-tip', children: [readout, time] });
    const stage = div({
        className: 'hs-stage',
        attrs: { tabindex: '0', role: 'group', 'aria-label': 'Gráfica de la sesión. Usa las flechas para recorrerla.' },
        children: [...areas, cursor, tip],
    });
    let index = -1;
    const show = (next) => {
        index = Math.max(0, Math.min(buckets.length - 1, next));
        const bucket = buckets[index];
        const x = ((index + 0.5) / buckets.length) * 100;
        stage.classList.add('is-active');
        cursor.style.left = `${x}%`;
        tip.style.left = `${x}%`;
        tip.style.transform = `translateX(${x < 15 ? 0 : x > 85 ? -100 : -50}%)`;
        time.textContent = clockText(index * step);
        const rows = bucket ? [
            [`${Math.round(bucket.power)} W`, zoneForPercent((bucket.power / ftp) * 100).color],
            bucket.heartRate && [`${Math.round(bucket.heartRate)} lpm`, '#ff6f8a'],
            bucket.cadence && [`${Math.round(bucket.cadence)} rpm`, null],
        ].filter(Boolean) : [['Sin datos', null]];
        readout.replaceChildren(...rows.map(([text, color]) => createElement('strong', { text, styles: color ? { '--key': color } : {}, className: color ? 'has-key' : '' })));
    };
    const hide = () => stage.classList.remove('is-active');
    const follow = (event) => {
        const box = stage.getBoundingClientRect();
        show(Math.floor(((event.clientX - box.left) / box.width) * buckets.length));
    };
    stage.addEventListener('pointermove', follow);
    stage.addEventListener('pointerdown', follow);
    stage.addEventListener('pointerleave', hide);
    stage.addEventListener('blur', hide);
    stage.addEventListener('keydown', (event) => {
        const move = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!move) return;
        event.preventDefault();
        show(index + move * (event.shiftKey ? 10 : 1));
    });

    const axis = div({ className: 'hp-profile-axis', children: timeTicks(seconds).map((tick) => createElement('span', {
        text: tick === 0 ? '0' : tick % 3600 === 0 ? `${tick / 3600} h` : `${Math.round(tick / 60)} min`,
        styles: { left: `${(tick / seconds) * 100}%` },
    })) });
    const key = (className, text) => createElement('li', { children: [createElement('i', { className }), createElement('span', { text })] });
    return div({ className: 'hs-chart', children: [
        createElement('ul', { className: 'hs-keys', children: [
            key('hs-key-power', 'Potencia, con el color de su zona'),
            hasTarget ? key('hs-key-target', 'Objetivo') : null,
            hasPulse ? key('hs-key-pulse', 'Pulso') : null,
        ] }),
        stage,
        axis,
    ] });
}
