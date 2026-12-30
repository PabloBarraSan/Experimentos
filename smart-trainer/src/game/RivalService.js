/**
 * RivalService - Tu rival eres tú: cada serie se corre contra una serie parecida de una sesión tuya anterior.
 *
 * Con ERG los vatios salen clavados al objetivo, así que comparar solo vatios daría siempre empate. Lo que cambia de un
 * día a otro es lo que cuestan: el rival rueda con sus vatios corregidos por el pulso. Con los mismos vatios y menos
 * pulso que entonces, vas por delante. Sin pulso en alguna de las dos, solo cuentan los vatios.
 */

const WORK_INTENSITY = 0.76;     // fracción de FTP desde la que un bloque cuenta como serie (igual que workoutSeries)
const MIN_SERIES_SECONDS = 30;
const TRACE_STEP = 5;            // s por punto de la traza guardada
const PULSE_FROM = 60;           // s: al empezar, el pulso aún está subiendo y no dice nada
const PULSE_MIN_SECONDS = 120;   // s de pulso, pasados los anteriores, para poder compararlo
const PULSE_RANGE = [0.88, 1.12];
const MIN_SCORE = 0.5;
const RECORD_WATTS = 2;
const RECORD_BEATS = 2;

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);

/** El modo demo inventa los datos: 88 rpm y 135 lpm clavados. */
export function isDemoSession(session) {
    if (session?.demo) return true;
    const points = session?.dataPoints || [];
    return points.length > 0 && points.every((point) => point.cadence === 88 && point.heartRate === 135);
}

/** Bloques de trabajo de una sesión, con su media y su traza. */
export function summarizeSeries(dataPoints, ftp) {
    const groups = [];
    for (const point of dataPoints || []) {
        if (!Number.isInteger(point.blockIndex) || !Number.isFinite(point.elapsedSeconds)) continue;
        const last = groups[groups.length - 1];
        if (last?.blockIndex === point.blockIndex) last.points.push(point);
        else groups.push({ blockIndex: point.blockIndex, points: [point] });
    }
    return groups.map(({ blockIndex, points }) => {
        const start = points[0].elapsedSeconds;
        const seconds = points[points.length - 1].elapsedSeconds - start + 1;
        const buckets = new Map();
        for (const point of points) {
            const key = Math.floor((point.elapsedSeconds - start) / TRACE_STEP);
            if (!buckets.has(key)) buckets.set(key, []);
            buckets.get(key).push(point);
        }
        const beating = (list) => list.map((point) => Number(point.heartRate) || 0).filter((value) => value > 0);
        const trace = [...buckets].map(([key, list]) => ({
            t: key * TRACE_STEP,
            power: mean(list.map((point) => Number(point.power) || 0)),
            heartRate: mean(beating(list)) || null,
        }));
        return {
            blockIndex,
            seconds,
            watts: mean(points.map((point) => Number(point.power) || 0)),
            target: mean(points.map((point) => Number(point.targetPower) || 0)),
            heartRate: pulseUntil(trace, seconds),
            trace,
        };
    }).filter((item) => item.seconds >= MIN_SERIES_SECONDS && item.target >= ftp * WORK_INTENSITY);
}

/** Pulso medio hasta `seconds`, sin el arranque; null si no hay bastante para comparar. */
export function pulseUntil(trace, seconds) {
    const beats = trace.filter((point) => point.t >= PULSE_FROM && point.t < seconds && point.heartRate).map((point) => point.heartRate);
    return beats.length * TRACE_STEP >= PULSE_MIN_SECONDS ? mean(beats) : null;
}

/** Lo que se guarda en memoria de cada sesión del historial; null si no sirve de rival. */
export function summarizeSession(session) {
    if (!['completed', 'abandoned'].includes(session?.status) || isDemoSession(session)) return null;
    const series = summarizeSeries(session.dataPoints, Number(session.ftp) || 200);
    return series.length ? { id: session.id, date: session.date, series } : null;
}

/** Parecido (hasta 1) entre una serie del plan y una hecha; 0 si no se pueden comparar. */
function likeness(planned, past) {
    if (!(planned.watts > 0) || !past) return 0;
    const watts = Math.abs(Math.log(past.watts / planned.watts));
    const length = Math.abs(Math.log(past.seconds / planned.duration));
    if (watts > 0.12 || length > 0.85) return 0;
    return 1 - watts * 3 - length * 0.4;
}

/**
 * Elige la sesión anterior más parecida (a igualdad, la más reciente) y empareja sus series con las de hoy.
 * @param {Array} planned - workoutSeries del entrenamiento: { blockIndex, duration, watts }
 * @param {Array} history - resúmenes de summarizeSession
 * @returns {{ date: string, series: Map<number, Object> } | null} series: blockIndex de hoy -> serie del rival
 */
export function pickRival(planned, history, now = Date.now()) {
    if (!planned.length) return null;
    let best = null;
    for (const session of history) {
        const series = new Map();
        let total = 0;
        planned.forEach((item, index) => {
            // La primera contra la primera, la segunda contra la segunda: el cansancio también se compara.
            const past = session.series[Math.min(index, session.series.length - 1)];
            const score = likeness(item, past);
            if (score > 0) series.set(item.blockIndex, past);
            total += score;
        });
        const days = Math.max(0, now - new Date(session.date).getTime()) / 86400000;
        const score = total / planned.length;
        const ranked = score - Math.min(0.3, days / 300);
        if (score >= MIN_SCORE && (!best || ranked > best.ranked)) best = { date: session.date, series, ranked };
    }
    return best && { date: best.date, series: best.series };
}

/** Punto de la traza del rival en el segundo `t` de la serie. */
export function traceAt(trace, t) {
    const index = Math.max(0, trace.findLastIndex((point) => point.t <= t));
    const from = trace[index];
    const to = trace[index + 1];
    if (!to) return from;
    const fraction = Math.max(0, Math.min(1, (t - from.t) / (to.t - from.t)));
    return {
        t,
        power: from.power + (to.power - from.power) * fraction,
        heartRate: from.heartRate && to.heartRate ? from.heartRate + (to.heartRate - from.heartRate) * fraction : from.heartRate,
    };
}

/** Vatios con los que rueda el rival: los suyos, corregidos por lo que cambia tu pulso respecto al suyo. */
export function rivalPower(point, heartRate) {
    if (!(heartRate > 0) || !(point.heartRate > 0)) return point.power;
    const [low, high] = PULSE_RANGE;
    return point.power * Math.max(low, Math.min(high, heartRate / point.heartRate));
}

/** «17 dic» */
export function shortDate(date) {
    return new Date(date).toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }).replace('.', '');
}

/** Frase que compara una serie con la del rival: «Mismos vatios · 4 lpm menos». */
export function compareSeries(current, past) {
    const watts = Math.round(current.watts - past.watts);
    const parts = [Math.abs(watts) < RECORD_WATTS ? 'Mismos vatios' : `${Math.abs(watts)} W ${watts > 0 ? 'más' : 'menos'}`];
    const seconds = Math.min(current.seconds, past.seconds);
    const mine = pulseUntil(current.trace, seconds);
    const theirs = pulseUntil(past.trace, seconds);
    if (mine && theirs) {
        const beats = Math.round(mine - theirs);
        parts.push(beats === 0 ? 'mismo pulso' : `${Math.abs(beats)} lpm ${beats > 0 ? 'más' : 'menos'}`);
    }
    return parts.join(' · ');
}

/**
 * Récord de una serie frente a todas las de duración parecida (±10 %): 'power' si es la de más vatios, 'pulse' si con los
 * mismos vatios es la de menos pulso. Sin ninguna comparable no hay récord que batir.
 */
export function seriesRecord(current, others) {
    const similar = others.filter((item) => Math.abs(item.seconds / current.seconds - 1) <= 0.1);
    if (!similar.length) return null;
    if (current.watts >= Math.max(...similar.map((item) => item.watts)) + RECORD_WATTS) return 'power';
    const pulses = similar
        .filter((item) => item.heartRate && Math.abs(item.watts / current.watts - 1) <= 0.03)
        .map((item) => item.heartRate);
    if (current.heartRate && pulses.length && current.heartRate <= Math.min(...pulses) - RECORD_BEATS) return 'pulse';
    return null;
}
