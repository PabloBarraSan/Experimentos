import { describe, expect, it } from 'vitest';
import { blockTitle, clock, focusState, powerStatus } from '../src/views/hudFocus.js';
import { workoutSeries } from '../src/expedition/landscapes.js';

const block = (type, duration, targetValue) => ({ type, duration, targetType: 'power_ftp', targetValue, targetValueEnd: null });
const blocks = [block('warmup', 600, 50), block('interval', 600, 95), block('rest', 240, 55), block('interval', 600, 95), block('cooldown', 300, 50)];

describe('panel principal del HUD', () => {
    it('dice si la potencia está por debajo, en rango o por encima', () => {
        expect(powerStatus(211, 214)).toBe('on');
        expect(powerStatus(190, 214)).toBe('low');
        expect(powerStatus(240, 214)).toBe('high');
        expect(powerStatus(190, 0)).toBe('free');
        expect(powerStatus(120, 214, 3)).toBe('settling');
    });

    it('no parpadea justo en el límite', () => {
        expect(powerStatus(212, 200, 60, 'on')).toBe('on');
        expect(powerStatus(212, 200, 60, 'high')).toBe('high');
        expect(powerStatus(214, 200, 60, 'on')).toBe('high');
    });

    it('nombra las series igual que el pórtico y el resto por su tipo', () => {
        const series = workoutSeries(blocks, 225);
        expect(blocks.map((item, index) => blockTitle(item, index, series)))
            .toEqual(['Calentamiento', 'Serie 1 de 2', 'Descanso', 'Serie 2 de 2', 'Vuelta a la calma']);
    });

    it('en el descanso enseña lo que viene y avisa al final', () => {
        const [, interval, rest, , cooldown] = blocks;
        const work = { ...interval, isSeries: true };
        const warmup = block('ramp', 600, 40);
        expect(focusState({ block: rest, next: work, remaining: 60 })).toEqual({ showNext: true, warn: false });
        expect(focusState({ block: rest, next: work, remaining: 10 })).toEqual({ showNext: true, warn: true });
        expect(focusState({ block: rest, next: cooldown, remaining: 5 })).toEqual({ showNext: true, warn: false });
        expect(focusState({ block: work, next: rest, remaining: 5 })).toEqual({ showNext: false, warn: false });
        expect(focusState({ block: warmup, next: work, remaining: 300 })).toEqual({ showNext: false, warn: false });
        expect(focusState({ block: warmup, next: work, remaining: 25 })).toEqual({ showNext: true, warn: false });
        expect(focusState({ block: rest, next: undefined, remaining: 5 })).toEqual({ showNext: false, warn: false });
    });

    it('escribe el tiempo sin cero delante', () => {
        expect(clock(462)).toBe('7:42');
        expect(clock(600)).toBe('10:00');
        expect(clock(3900)).toBe('1:05:00');
        expect(clock(9.2)).toBe('0:10');
        expect(clock(-1)).toBe('0:00');
    });
});
