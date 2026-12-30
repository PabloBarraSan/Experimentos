/** Historial: cómo vas (12 semanas), tus mejores marcas y todas las sesiones por mes. */

import './home.css';
import './history.css';
import { button, createElement, div, icon } from '../utils/dom.js';
import { mapSessions } from '../storage/sessions.js';
import { shortDate, summarizeSession } from '../game/RivalService.js';
import {
    comparePeriods, groupByMonth, powerBests, spanText, summarizeForHistory, totals, weeklyLoad,
} from '../history/historyData.js';
import { createSilhouette } from '../history/effortChart.js';
import { createWeeklyChart } from '../history/WeeklyLoadChart.js';
import { openSessionDetail } from '../history/SessionDetail.js';

const PAGE_SIZE = 40;

/** «+1 h 05 min» frente al periodo anterior; nada si no hubo con qué comparar. */
function difference(now, before, format) {
    if (!before) return null;
    const change = format(Math.abs(now - before));
    return change === format(0) ? 'Igual' : `${now > before ? '+' : '−'}${change}`;
}

function progressCard(items) {
    const { current, previous } = comparePeriods(items);
    const whole = (value) => String(Math.round(value));
    const stat = (value, label, change) => div({ className: 'hp-stat', children: [
        createElement('strong', { text: value }),
        createElement('span', { text: label }),
        change ? createElement('em', { text: change }) : null,
    ] });
    return createElement('section', { className: 'hp-card hp-card-pad hs-progress', children: [
        createElement('h2', { text: previous.sessions ? 'Tus últimas 4 semanas, frente a las 4 anteriores' : 'Tus últimas 4 semanas' }),
        div({ className: 'hp-stats', children: [
            stat(spanText(current.seconds), 'Tiempo', difference(current.seconds, previous.seconds, spanText)),
            stat(whole(current.tss), 'Carga TSS', difference(current.tss, previous.tss, whole)),
            stat(whole(current.sessions), current.sessions === 1 ? 'Sesión' : 'Sesiones', difference(current.sessions, previous.sessions, whole)),
        ] }),
        createElement('h3', { text: 'Tiempo por semana e intensidad' }),
        createWeeklyChart(weeklyLoad(items)),
    ] });
}

function bestsCard(items, open) {
    const bests = powerBests(items);
    if (!bests.length) return null;
    return createElement('section', { className: 'hp-card hp-panel hs-bests', children: [
        createElement('h2', { text: 'Tus mejores marcas' }),
        ...bests.map((best) => button({
            className: 'hs-best',
            attrs: { type: 'button' },
            events: { click: () => open(best.item) },
            children: [
                createElement('span', { text: best.label }),
                createElement('strong', { text: String(best.watts), children: [createElement('small', { text: ' W' })] }),
                createElement('em', { text: shortDate(best.item.date) }),
            ],
        })),
    ] });
}

function sessionRow(item, open) {
    const tags = [item.demo && 'Demo', item.abandoned && 'Sin terminar'].filter(Boolean);
    const value = (number, unit, className) => createElement('span', { className, children: number ? [
        createElement('b', { text: String(number) }),
        createElement('small', { text: unit }),
    ] : [] });
    return button({
        className: 'hs-row',
        attrs: { type: 'button' },
        events: { click: () => open(item) },
        children: [
            createElement('span', { className: 'hs-day', children: [
                createElement('b', { text: String(item.date.getDate()) }),
                createElement('small', { text: item.date.toLocaleDateString('es-ES', { weekday: 'short' }).replace('.', '') }),
            ] }),
            createElement('span', { className: 'hs-name', children: [
                createElement('b', { text: item.name }),
                createElement('small', { text: [spanText(item.seconds), item.rpe && `Esfuerzo ${item.rpe}/10`, ...tags].filter(Boolean).join(' · ') }),
            ] }),
            createSilhouette(item.silhouette, item.ftp),
            createElement('span', { className: 'hs-values', children: [
                value(Math.round(item.watts), 'W'),
                value(Math.round(item.heartRate), 'lpm'),
                value(Math.round(item.tss), 'TSS'),
            ] }),
        ],
    });
}

function sessionList(items, open) {
    const list = div({ className: 'hs-months' });
    const months = groupByMonth(items);
    let shown = PAGE_SIZE;
    const paint = () => {
        let left = shown;
        const sections = [];
        for (const month of months) {
            if (left <= 0) break;
            const { sessions, seconds, tss } = totals(month.items.filter((item) => !item.demo));
            sections.push(createElement('section', { children: [
                createElement('header', { className: 'hs-month', children: [
                    createElement('h2', { text: month.date.toLocaleDateString('es-ES', { month: 'long', ...(month.date.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) }) }),
                    createElement('p', { text: `${sessions} ${sessions === 1 ? 'sesión' : 'sesiones'} · ${spanText(seconds)} · ${Math.round(tss)} TSS` }),
                ] }),
                ...month.items.slice(0, left).map((item) => sessionRow(item, open)),
            ] }));
            left -= month.items.length;
        }
        if (items.length > shown) {
            sections.push(button({ text: `Ver más (${items.length - shown})`, className: 'hp-btn hs-more', attrs: { type: 'button' }, events: { click: () => {
                const next = shown;
                shown += PAGE_SIZE;
                paint();
                list.querySelectorAll('.hs-row')[next]?.focus({ preventScroll: true });
            } } }));
        }
        list.replaceChildren(...sections);
    };
    paint();
    return list;
}

function emptyState(onStart) {
    return createElement('section', { className: 'hp-card hs-empty', children: [
        createElement('h2', { text: 'Aquí verás tu progreso' }),
        createElement('p', { text: 'Cuando termines tu primer entreno tendrás su gráfica, tus series y tus mejores marcas.' }),
        button({ text: 'Elegir un entreno', className: 'hp-btn hp-btn--primary', attrs: { type: 'button' }, events: { click: onStart } }),
    ] });
}

/**
 * @param {Object} options
 * @param {() => void} options.onBack
 * @param {() => void} options.onStart ir a elegir entreno
 * @param {(workoutId: string) => (() => void)|null} options.repeatAction cómo repetir un entreno; null si ya no existe
 */
export function HistoryView({ onBack, onStart, repeatAction }) {
    const content = div({ className: 'hs-content', attrs: { 'aria-busy': 'true' }, children: [div({ className: 'hp-card hs-wait' })] });
    const page = div({ className: 'hp hs', children: [div({ className: 'hp-shell', children: [
        createElement('header', { className: 'hp-topbar', children: [
            button({ className: 'hp-btn hp-back', attrs: { type: 'button' }, children: [icon('chevronLeft', 20), createElement('span', { text: 'Inicio' })], events: { click: onBack } }),
        ] }),
        createElement('h1', { className: 'hp-prep-title', text: 'Historial' }),
        content,
    ] })] });

    async function load() {
        let rivals = null; // se leen una vez, al abrir el primer detalle
        const items = await mapSessions(summarizeForHistory);
        const real = items.filter((item) => !item.demo);
        const open = (item) => openSessionDetail({
            host: page,
            item,
            loadHistory: () => { rivals ||= mapSessions(summarizeSession); return rivals; },
            onRepeat: repeatAction(item.workoutId),
            onDeleted: refresh,
        });
        const bests = bestsCard(real, open);
        content.replaceChildren(...(items.length ? [
            real.length ? div({ className: `hs-top${bests ? '' : ' is-single'}`, children: [progressCard(real), bests] }) : null,
            sessionList(items, open),
        ].filter(Boolean) : [emptyState(onStart)]));
    }

    function refresh() {
        return load().catch((error) => {
            console.error('Error cargando historial:', error);
            content.replaceChildren(createElement('section', { className: 'hp-card hs-empty', children: [
                createElement('h2', { text: 'No se pudo cargar el historial' }),
                button({ text: 'Reintentar', className: 'hp-btn', attrs: { type: 'button' }, events: { click: refresh } }),
            ] }));
        }).finally(() => content.removeAttribute('aria-busy'));
    }

    refresh();
    return page;
}
