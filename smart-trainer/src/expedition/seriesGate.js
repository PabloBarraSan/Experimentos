/**
 * seriesGate - Qué pórtico toca y dónde va, para que se cruce justo cuando empieza la serie.
 *
 * El plan prevé a qué distancia estará el ciclista al empezar cada serie, pero su potencia real lo adelanta o lo
 * retrasa. Lejos, el pórtico va donde dice el plan; en los últimos segundos manda el reloj de la sesión.
 */

import { smoothstep } from './scene/noise.js';

const CLOCK_FROM = 45;  // s que faltan cuando el reloj empieza a mandar sobre el plan
const CLOCK_FULL = 20;  // s que faltan cuando manda del todo (el pórtico aún está a más de 100 m)
const MIN_NOTICE = 4;   // s: con menos aviso (bloque saltado) no aparece un pórtico delante de la cara

/** Distancia de ruta (m) del pórtico cuando faltan `remaining` segundos para la serie. */
export function gateDistance({ distance, speed, remaining, planned }) {
    const clock = distance + Math.max(0, remaining) * speed;
    const weight = 1 - smoothstep(CLOCK_FULL, CLOCK_FROM, remaining);
    return planned + (clock - planned) * weight;
}

/**
 * Próximo pórtico: la serie que viene o, si no quedan, la meta del entrenamiento. `standing`: ya hay uno puesto, que
 * se mantiene hasta que se cruza.
 */
export function nextGate(series, duration, elapsed, standing = false) {
    const notice = standing ? 0 : MIN_NOTICE;
    const next = series.find((item) => item.start - elapsed > notice);
    if (next) return { ...gateLabel(next), start: next.start, finish: false };
    if (duration - elapsed > notice) {
        return { title: 'Meta', subtitle: formatDuration(duration), start: duration, finish: true };
    }
    return null;
}

function gateLabel({ number, total, duration, watts }) {
    return {
        title: total > 1 ? `Serie ${number}/${total}` : 'Tu serie',
        subtitle: watts > 0 ? `${watts} W · ${formatDuration(duration)}` : formatDuration(duration),
    };
}

/** 600 → «10 min», 75 → «1:15», 45 → «45 s». */
export function formatDuration(seconds) {
    const total = Math.round(seconds);
    if (total < 60) return `${total} s`;
    if (total % 60 === 0) return `${total / 60} min`;
    return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}
