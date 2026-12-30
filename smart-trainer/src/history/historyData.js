/**
 * historyData - Lo que enseña el historial, calculado una vez por sesión para no tener las muestras en memoria.
 */

import { isDemoSession } from '../game/RivalService.js';

const DAY = 86400000;
const SILHOUETTE_POINTS = 96;

/** Tres grupos de intensidad para la carga semanal: seis zonas en una columna tan fina no se distinguen. */
export const LOAD_GROUPS = [
    { key: 'easy', label: 'Suave', color: '#3f97cf', zones: ['z1', 'z2'] },
    { key: 'steady', label: 'Tempo y umbral', color: '#c08a1e', zones: ['z3', 'z4'] },
    { key: 'hard', label: 'Por encima del umbral', color: '#e8506a', zones: ['z5', 'z6', 'z7'] },
];

const BEST_DURATIONS = [[60, '1 min'], [300, '5 min'], [600, '10 min'], [1200, '20 min']];

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null);

/**
 * Muestras repartidas en tramos iguales de tiempo: { seconds, step, buckets: [{ power, target, heartRate, cadence } | null] }.
 * Un tramo sin muestras (rodillo desconectado) queda en null.
 */
export function bucketSamples(dataPoints, count) {
    const points = dataPoints || [];
    if (!points.length) return { seconds: 0, step: 1, buckets: [] };
    const origin = points[0].timestamp;
    const timeOf = (point) => (Number.isFinite(point.elapsedSeconds) ? point.elapsedSeconds : (point.timestamp - origin) / 1000);
    const start = timeOf(points[0]);
    const seconds = Math.max(1, timeOf(points[points.length - 1]) - start);
    // Nunca más fino que el muestreo real (el rodillo no llega a una muestra por segundo): saldrían huecos falsos.
    const step = Math.max(1, seconds / count, (1.5 * seconds) / points.length);
    const groups = Array.from({ length: Math.ceil(seconds / step) }, () => []);
    for (const point of points) {
        const index = Math.max(0, Math.min(groups.length - 1, Math.floor((timeOf(point) - start) / step)));
        groups[index].push(point);
    }
    const average = (list, key, valid) => mean(list.map((point) => Number(point[key])).filter(valid));
    return {
        seconds,
        step,
        buckets: groups.map((list) => (list.length ? {
            power: average(list, 'power', (value) => value >= 0) ?? 0,
            target: average(list, 'targetPower', (value) => value > 0),
            heartRate: average(list, 'heartRate', (value) => value > 0),
            cadence: average(list, 'cadence', (value) => value > 0),
        } : null)),
    };
}

/** Ficha de una sesión para la lista; null si no llegó a terminar o no tiene métricas. */
export function summarizeForHistory(session) {
    if (!['completed', 'abandoned'].includes(session?.status) || !session.metrics) return null;
    const { metrics } = session;
    const zones = metrics.zones || {};
    return {
        id: session.id,
        workoutId: session.workoutId || null,
        date: new Date(session.date),
        name: session.workoutName || 'Entrenamiento libre',
        abandoned: session.status === 'abandoned',
        demo: isDemoSession(session),
        seconds: session.duration || 0,
        watts: metrics.power?.avg || 0,
        heartRate: metrics.heartRate?.avg || 0,
        tss: metrics.intensity?.tss || 0,
        rpe: session.feedback?.rpe || null,
        ftp: Number(session.ftp) || 200,
        load: LOAD_GROUPS.map((group) => group.zones.reduce((sum, zone) => sum + (zones[zone] || 0), 0)),
        curve: metrics.powerCurve || {},
        silhouette: bucketSamples(session.dataPoints, SILHOUETTE_POINTS).buckets.map((bucket) => (bucket ? Math.round(bucket.power) : 0)),
    };
}

function startOfWeek(date) {
    const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
    day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
    return day;
}

/** Últimas `count` semanas (de lunes a domingo), de la más antigua a la actual. */
export function weeklyLoad(items, count = 12, now = new Date()) {
    const current = startOfWeek(now);
    const weeks = Array.from({ length: count }, (_, index) => {
        const start = new Date(current);
        start.setDate(start.getDate() - (count - 1 - index) * 7);
        return { start, sessions: 0, seconds: 0, tss: 0, load: LOAD_GROUPS.map(() => 0) };
    });
    for (const item of items) {
        const key = startOfWeek(item.date).getTime();
        const week = weeks.find((candidate) => candidate.start.getTime() === key);
        if (!week) continue;
        week.sessions += 1;
        week.seconds += item.seconds;
        week.tss += item.tss;
        item.load.forEach((seconds, index) => { week.load[index] += seconds; });
    }
    return weeks;
}

export function totals(items) {
    return items.reduce((sum, item) => ({
        sessions: sum.sessions + 1,
        seconds: sum.seconds + item.seconds,
        tss: sum.tss + item.tss,
    }), { sessions: 0, seconds: 0, tss: 0 });
}

/** Últimos `days` días frente a los `days` anteriores. */
export function comparePeriods(items, days = 28, now = new Date()) {
    const age = (item) => (now - item.date) / DAY;
    return {
        current: totals(items.filter((item) => age(item) < days)),
        previous: totals(items.filter((item) => age(item) >= days && age(item) < days * 2)),
    };
}

/** Mejor potencia media por duración, con la sesión en que se hizo; a igualdad, la primera vez. */
export function powerBests(items) {
    return BEST_DURATIONS.map(([seconds, label]) => {
        let best = null;
        for (const item of items) {
            const watts = Math.round(item.curve[seconds] || 0);
            if (watts > 0 && (!best || watts > best.watts || (watts === best.watts && item.date < best.item.date))) best = { watts, item };
        }
        return best && { seconds, label, ...best };
    }).filter(Boolean);
}

/** Meses con sus sesiones, en el orden en que llegan. */
export function groupByMonth(items) {
    const months = [];
    for (const item of items) {
        const key = `${item.date.getFullYear()}-${item.date.getMonth()}`;
        if (months.at(-1)?.key !== key) months.push({ key, date: item.date, items: [] });
        months.at(-1).items.push(item);
    }
    return months;
}

/** «1 h 05 min», «45 min» */
export function spanText(seconds) {
    const minutes = Math.round((seconds || 0) / 60);
    const hours = Math.floor(minutes / 60);
    return hours ? `${hours} h ${String(minutes % 60).padStart(2, '0')} min` : `${minutes} min`;
}

/** «58:20», «1:05:00» */
export function clockText(seconds) {
    const total = Math.round(seconds || 0);
    const rest = `${String(Math.floor((total % 3600) / 60)).padStart(total >= 3600 ? 2 : 1, '0')}:${String(total % 60).padStart(2, '0')}`;
    return total >= 3600 ? `${Math.floor(total / 3600)}:${rest}` : rest;
}
