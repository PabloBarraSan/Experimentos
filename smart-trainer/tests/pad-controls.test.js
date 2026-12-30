import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SKIP_HOLD_MS, createPadControls } from '../src/game/padControls.js';

describe('mandos en la expedición', () => {
    let actions;
    let choosing;
    let pads;
    const press = (pad, button, pressed = true) => pads.handle({ pad, button, pressed });
    beforeEach(() => {
        vi.useFakeTimers();
        choosing = false;
        actions = Object.fromEntries(['up', 'down', 'pause', 'extend', 'skip', 'skipHint', 'route'].map((name) => [name, vi.fn()]));
        pads = createPadControls({ actions, choosing: () => choosing });
    });
    afterEach(() => vi.useRealTimers());

    it('cada pulsación cuenta una vez aunque el mando repita el aviso', () => {
        for (let i = 0; i < 5; i += 1) press('right', 'Shifter');
        press('right', 'Shifter', false);
        press('right', 'Shifter');
        expect(actions.up).toHaveBeenCalledTimes(2);
    });

    it('el mismo botón hace cosas distintas en cada mando', () => {
        press('left', 'B');
        expect(actions.down).toHaveBeenCalledOnce();
        expect(actions.pause).not.toHaveBeenCalled();
        press('right', 'B');
        expect(actions.pause).toHaveBeenCalledOnce();
        expect(() => press('right', 'Z')).not.toThrow();
    });

    it('saltar pide mantener: un toque solo avisa', () => {
        press('right', 'A');
        vi.advanceTimersByTime(SKIP_HOLD_MS - 100);
        press('right', 'A', false);
        vi.advanceTimersByTime(5000);
        expect(actions.skipHint).toHaveBeenCalledOnce();
        expect(actions.skip).not.toHaveBeenCalled();
        press('right', 'A');
        press('right', 'A');
        vi.advanceTimersByTime(5000);
        expect(actions.skip).toHaveBeenCalledOnce();
    });

    it('si el mando se cae con A apretado no salta, y al volver responde', () => {
        press('right', 'A');
        pads.reset();
        vi.advanceTimersByTime(5000);
        expect(actions.skip).not.toHaveBeenCalled();
        press('right', 'A');
        expect(actions.skipHint).toHaveBeenCalledTimes(2);
    });

    it('con una elección de ruta las flechas eligen y no tocan la intensidad', () => {
        choosing = true;
        press('left', 'Z');
        press('left', 'Y');
        press('left', 'A');
        expect(actions.route.mock.calls.map(([index]) => index)).toEqual([0, 1, 2]);
        expect(actions.up).not.toHaveBeenCalled();
    });
});
