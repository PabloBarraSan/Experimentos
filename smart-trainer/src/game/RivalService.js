/**
 * RivalService - Tu rival eres tú: cada serie se corre contra una serie parecida de una sesión tuya anterior.
 *
 * Con ERG los vatios salen clavados al objetivo, así que comparar solo vatios daría siempre empate. Lo que cambia de un
 * día a otro es lo que cuestan: el rival rueda con sus vatios corregidos por el pulso. Con los mismos vatios y menos
 * pulso que entonces, vas por delante. Sin pulso en alguna de las dos, solo cuentan los vatios.
 */

const WORK_INTENSITY = 0.76;     // fracción de FTP desde la que un bloque cuenta como serie (igual que workoutSeries)
const MIN_SERIES_SECONDS = 25;   // medidos: a una serie de 30 s le pueden faltar muestras en los extremos
const RAMP_CHANGE = 0.08;        // si el objetivo cambia más que esto dentro del bloque, es una rampa
const TRACE_STEP = 5;            // s por punto de la traza guardada
const DISPLAY_LAG = 1;           // s: en pantalla, media de los últimos 3 s (1,5 de retraso), menos medio de cada muestra
const PULSE_FROM = 60;           // s: al empezar, el pulso aún está subiendo y no dice nada
const PULSE_MIN_SECONDS = 120;   // s de pulso, pasados los anteriores, para poder compararlo
const PULSE_COVERAGE = 2 / 3;    // parte de la serie con pulso para que su media valga
const PULSE_EASE = 30;           // s que tarda en contar del todo, para que el rival no pegue un tirón
const PULSE_RANGE = [0.88, 1.12];
const MIN_SCORE = 0.5;
const RECORD_WATTS = 2;
const RECORD_BEATS = 2;

const mean = (values) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);

/** El modo demo inventa los datos: 88 rpm y 135 lpm clavados. */
export function isDemoSession(session) {
    return Boolean(session?.demo) || hasOnlyDemoData(session);
}

/** Todas las muestras son inventadas. Una sesión real continuada en modo demo no cuenta: conserva lo pedaleado. */
export function hasOnlyDemoData(session) {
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
        // Un tramo con el pulsómetro cortado más de la mitad del tiempo se queda sin pulso.
        const pulse = (list) => {
            const beats = list.map((point) => Number(point.heartRate) || 0).filter((value) => value > 0);
            return beats.length * 2 >= list.length ? mean(beats) || null : null;
        };
        const trace = [...buckets].map(([key, list]) => ({
            t: key * TRACE_STEP,
            power: mean(list.map((point) => Number(point.power) || 0)),
            heartRate: pulse(list),
        }));
        const targets = points.map((point) => Number(point.targetPower) || 0);
        const steady = targets.slice(2, -2);
        return {
            blockIndex,
            free: !targets.some((value) => value > 0), // esfuerzo libre de un test: vale como marca, no como rival
            ramp: steady.length > 1 && Math.abs(steady[steady.length - 1] - steady[0]) > steady[0] * RAMP_CHANGE,
            seconds,
            watts: mean(points.map((point) => Number(point.power) || 0)),
            target: mean(targets),
            heartRate: pulseUntil(trace, seconds),
            trace,
        };
    }).filter((item) => item.seconds >= MIN_SERIES_SECONDS && !item.ramp
        && (item.free ? item.watts : item.target) >= ftp * WORK_INTENSITY);
}

/** Pulso medio hasta `seconds`, sin el arranque; null si no hay bastante para comparar. */
export function pulseUntil(trace, seconds) {
    const beats = trace.filter((point) => point.t >= PULSE_FROM && point.t < seconds && point.heartRate).map((point) => point.heartRate);
    const needed = Math.max(PULSE_MIN_SECONDS, (seconds - PULSE_FROM) * PULSE_COVERAGE);
    return beats.length * TRACE_STEP >= needed ? mean(beats) : null;
}

/** Lo que se guarda en memoria de cada sesión del historial; null si no sirve de rival. */
export function summarizeSession(session) {
    if (!['completed', 'abandoned'].includes(session?.status) || isDemoSession(session)) return null;
    const series = summarizeSeries(session.dataPoints, Number(session.ftp) || 200);
    return series.length ? { id: session.id, date: session.date, series } : null;
}

/** Parecido (hasta 1) entre dos series ({ watts, seconds }); 0 si no se pueden comparar. */
function likeness(a, b) {
    if (!(a.watts > 0) || !(b.watts > 0)) return 0;
    const watts = Math.abs(Math.log(a.watts / b.watts));
    const length = Math.abs(Math.log(a.seconds / b.seconds));
    return watts > 0.12 || length > 0.85 ? 0 : 1 - watts * 3 - length * 0.4;
}

/** Si dos series ({ watts, seconds }) se parecen lo bastante para correr una contra otra. */
export function comparable(a, b) {
    return likeness(a, b) > 0;
}

/**
 * Empareja las series de hoy con las de otro día sin repetir ninguna y en el mismo orden: la primera contra la primera y
 * la segunda contra la segunda, porque el cansancio también se compara. Devuelve las parejas [hoy, otro día, parecido].
 */
function alignSeries(planned, past) {
    // Redondeado: un segundo de más o de menos no debe descolocar a las siguientes.
    const like = planned.map((item) => past.map((other) => Math.round(likeness(item, other) * 20) / 20));
    const best = Array.from({ length: planned.length + 1 }, () => new Array(past.length + 1).fill(0));
    const paired = (i, j) => (like[i][j] > 0 ? like[i][j] * planned[i].seconds + best[i + 1][j + 1] : -1);
    for (let i = planned.length - 1; i >= 0; i -= 1) {
        for (let j = past.length - 1; j >= 0; j -= 1) best[i][j] = Math.max(paired(i, j), best[i + 1][j], best[i][j + 1]);
    }
    const pairs = [];
    for (let i = 0, j = 0; i < planned.length && j < past.length;) {
        if (paired(i, j) >= best[i][j] - 1e-6) {
            pairs.push([planned[i], past[j], like[i][j]]);
            i += 1;
            j += 1;
        } else if (best[i][j + 1] >= best[i + 1][j]) j += 1;
        else i += 1;
    }
    return pairs;
}

/**
 * Elige la sesión anterior más parecida (a igualdad, la más reciente) y empareja sus series con las de hoy.
 * @param {Array} plan - workoutSeries del entrenamiento: { blockIndex, duration, watts }
 * @param {Array} history - resúmenes de summarizeSession
 * @returns {{ date: string, series: Map<number, Object> } | null} series: blockIndex de hoy -> serie del rival
 */
export function pickRival(plan, history, ftp, now = Date.now()) {
    const planned = plan
        .filter((item) => item.watts >= ftp * WORK_INTENSITY)
        .map((item) => ({ blockIndex: item.blockIndex, watts: item.watts, seconds: item.duration }));
    if (!planned.length) return null;
    const totalSeconds = planned.reduce((sum, item) => sum + item.seconds, 0);
    let best = null;
    for (const session of history) {
        const pairs = alignSeries(planned, session.series.filter((past) => !past.free));
        const series = new Map(pairs.map(([item, past]) => [item.blockIndex, past]));
        const days = Math.max(0, now - new Date(session.date).getTime()) / 86400000;
        // Pesa el tiempo: una serie larga sin pareja resta más que una activación.
        const score = pairs.reduce((sum, [item, , like]) => sum + like * item.seconds, 0) / totalSeconds;
        const ranked = score - Math.min(0.3, days / 300);
        if (score >= MIN_SCORE && (!best || ranked > best.ranked)) best = { date: session.date, series, ranked };
    }
    return best && { date: best.date, series: best.series };
}

/**
 * Punto del rival en el segundo `t` de la serie, con el mismo retraso que llevan tus vatios en pantalla. Mientras dura ese
 * retraso rueda con `startPower`, los vatios con los que llegas tú. Cada tramo se aplica entero y sin suavizar: así gasta
 * la misma energía que gastaste entonces y una serie calcada acaba en empate.
 */
export function rivalPoint(trace, t, startPower) {
    const at = t - DISPLAY_LAG;
    if (at < 0) return { ...trace[0], power: startPower };
    return { ...trace[Math.max(0, trace.findLastIndex((point) => point.t <= at))], t: at };
}

/** Si un duelo de `seconds` da para comparar el pulso; en los cortos aún está subiendo y solo cuentan los vatios. */
export function pulseCounts(seconds) {
    return seconds >= PULSE_FROM + PULSE_MIN_SECONDS;
}

/** Vatios con los que rueda el rival: los suyos, corregidos (pasado el arranque) por lo que cambia tu pulso. */
export function rivalPower(point, heartRate) {
    const weight = Math.max(0, Math.min(1, (point.t - PULSE_FROM) / PULSE_EASE));
    if (!weight || !(heartRate > 0) || !(point.heartRate > 0)) return point.power;
    const [low, high] = PULSE_RANGE;
    return point.power * (1 + (Math.max(low, Math.min(high, heartRate / point.heartRate)) - 1) * weight);
}

/**
 * Metros a los que se dibuja el rival para una diferencia real de `gap` (positiva si vas delante). En una serie larga os
 * podéis llevar cien metros y dejaría de verse: el panel enseña los reales y en la carretera se queda siempre a la vista.
 */
export function drawnGap(gap) {
    return gap > 0 ? 2.4 * (1 - Math.exp(-gap / 8)) : -28 * (1 - Math.exp(gap / 28));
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
