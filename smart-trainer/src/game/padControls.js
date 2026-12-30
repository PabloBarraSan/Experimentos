/**
 * padControls - Mandos Zwift Play en la expedición.
 *
 *   Mando derecho: lateral, intensidad +5 %; Y, un minuto más; B, pausa o seguir; A mantenido, saltar el bloque.
 *   Mando izquierdo: lateral, intensidad −5 %; flechas arriba y abajo, intensidad.
 *   Con una elección de ruta en pantalla, las flechas eligen: izquierda, arriba o derecha.
 *
 * En los dos mandos los botones llegan con los mismos nombres: en el izquierdo, Y Z A B son arriba, izquierda, derecha y
 * abajo. El mando repite el aviso mientras se aprieta, así que solo cuenta el momento en que el botón baja.
 */

export const SKIP_HOLD_MS = 900; // saltar un bloque sin querer estropea la serie: hay que mantener

export const PAD_HELP = 'Mandos: laterales, intensidad · B, pausa · mantén A, saltar bloque · Y, +1 min';

const PRESSES = {
    left: { Shifter: 'down', B: 'down', Y: 'up', ONOFF: 'pause' },
    right: { Shifter: 'up', B: 'pause', Y: 'extend', ONOFF: 'pause' },
};
const ROUTES = { Z: 0, Y: 1, A: 2 }; // izquierda, arriba (la del medio) y derecha

/**
 * @param {Object} actions - up, down, pause, extend, skip, skipHint: funciones sin argumentos; route(index)
 * @param {() => boolean} choosing - si hay una elección de ruta en pantalla
 */
export function createPadControls({ actions, choosing = () => false }) {
    const held = new Set();
    let skipTimer = null;

    const cancelSkip = () => {
        clearTimeout(skipTimer);
        skipTimer = null;
    };

    return {
        handle({ button, pressed, pad }) {
            const key = `${pad}:${button}`;
            const isSkip = key === 'right:A';
            if (!pressed) {
                held.delete(key);
                if (isSkip) cancelSkip();
                return;
            }
            if (held.has(key)) return;
            held.add(key);
            if (pad === 'left' && choosing() && button in ROUTES) actions.route(ROUTES[button]);
            else if (isSkip) {
                actions.skipHint();
                cancelSkip();
                skipTimer = setTimeout(() => {
                    skipTimer = null;
                    actions.skip();
                }, SKIP_HOLD_MS);
            } else actions[PRESSES[pad]?.[button]]?.();
        },
        /** Olvida lo apretado: si un mando se cae con un botón pulsado, nunca llega el aviso de soltarlo. */
        reset() {
            held.clear();
            cancelSkip();
        },
    };
}
