/** Horas por semana, apiladas por intensidad. Al pasar por una semana se ve su desglose. */

import { createElement, div } from '../utils/dom.js';
import { LOAD_GROUPS, spanText } from './historyData.js';

const STEPS = [900, 1800, 3600, 7200, 10800, 18000, 36000];
const dayText = (date) => date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }).replace('.', '');

function weekName(week, index, count) {
    if (index === count - 1) return 'Esta semana';
    const end = new Date(week.start);
    end.setDate(end.getDate() + 6);
    return `${dayText(week.start)} – ${dayText(end)}`;
}

function tooltip(week, name) {
    const line = (color, label, value) => createElement('li', { children: [
        createElement('i', { styles: { background: color } }),
        createElement('span', { text: label }),
        createElement('strong', { text: value }),
    ] });
    return div({ className: 'hs-week-tip', attrs: { 'aria-hidden': 'true' }, children: [
        createElement('b', { text: name }),
        createElement('ul', { children: LOAD_GROUPS.map((group, index) => (week.load[index] ? line(group.color, group.label, spanText(week.load[index])) : null)).reverse() }),
        createElement('p', { text: week.sessions ? `${week.sessions} ${week.sessions === 1 ? 'sesión' : 'sesiones'} · ${Math.round(week.tss)} TSS` : 'Sin sesiones' }),
    ] });
}

export function createWeeklyChart(weeks) {
    const heights = weeks.map((week) => week.load.reduce((sum, seconds) => sum + seconds, 0));
    const peak = Math.max(...heights, 1800);
    const step = STEPS.find((candidate) => peak / candidate <= 3) || 72000;
    const top = Math.ceil(peak / step) * step;
    const lines = Array.from({ length: top / step }, (_, index) => (index + 1) * step);
    return div({ className: 'hs-weeks', children: [
        div({ className: 'hs-weeks-plot', children: [
            ...lines.map((seconds) => div({ className: 'hs-gridline', styles: { bottom: `${(seconds / top) * 100}%` }, children: [
                createElement('span', { text: seconds % 3600 ? `${Math.round(seconds / 60)} min` : `${seconds / 3600} h` }),
            ] })),
            createElement('ul', { className: 'hs-weeks-cols', children: weeks.map((week, index) => {
                const name = weekName(week, index, weeks.length);
                const detail = LOAD_GROUPS.map((group, at) => `${group.label.toLowerCase()} ${spanText(week.load[at])}`).join(', ');
                return createElement('li', {
                    className: index === weeks.length - 1 ? 'is-current' : '',
                    attrs: { tabindex: '0', 'aria-label': `${name}: ${week.sessions ? detail : 'sin sesiones'}` },
                    children: [
                        div({ className: 'hs-bar', styles: { height: `${(heights[index] / top) * 100}%` }, children: LOAD_GROUPS.map((group, at) => (
                            week.load[at] ? createElement('i', { styles: { flexGrow: String(week.load[at]), background: group.color } }) : null
                        )).reverse() }),
                        tooltip(week, name),
                    ],
                });
            }) }),
        ] }),
        createElement('div', { className: 'hs-weeks-axis', attrs: { 'aria-hidden': 'true' }, children: weeks.map((week, index) => createElement('span', {
            text: (weeks.length - 1 - index) % 3 === 0 ? (index === weeks.length - 1 ? 'Esta' : dayText(week.start)) : '',
        })) }),
        createElement('ul', { className: 'hs-keys', children: LOAD_GROUPS.map((group) => createElement('li', { children: [
            createElement('i', { styles: { background: group.color } }),
            createElement('span', { text: group.label }),
        ] })) }),
    ] });
}
