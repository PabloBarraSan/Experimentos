import { describe, expect, it } from 'vitest';
import {
    compareSeries, isDemoSession, pickRival, pulseUntil, rivalPower, seriesRecord, summarizeSeries, summarizeSession, traceAt,
} from '../src/game/RivalService.js';

/** Sesión con un calentamiento y series: [vatios, segundos, pulso]. */
function session(date, series, extra = {}) {
    const dataPoints = [];
    let elapsed = 0;
    const add = (blockIndex, watts, seconds, heartRate) => {
        for (let s = 0; s < seconds; s += 1) {
            dataPoints.push({ elapsedSeconds: elapsed++, blockIndex, power: watts, targetPower: watts, heartRate, cadence: 90 });
        }
    };
    add(0, 110, 120, 100);
    series.forEach(([watts, seconds, heartRate], index) => {
        add(index * 2 + 1, watts, seconds, heartRate);
        add(index * 2 + 2, 120, 60, 110);
    });
    return { id: date, date, status: 'completed', ftp: 225, dataPoints, ...extra };
}
const plan = (...items) => items.map(([watts, duration], index) => ({ blockIndex: index * 2 + 1, watts, duration }));
const NOW = new Date('2026-12-30').getTime();

describe('resumen de una sesión', () => {
    it('se queda con las series y deja fuera calentamiento y descansos', () => {
        const [first, second, ...rest] = summarizeSession(session('2026-12-17', [[200, 600, 135], [200, 600, 140]])).series;
        expect(rest).toEqual([]);
        expect(first).toMatchObject({ blockIndex: 1, seconds: 600, watts: 200, heartRate: 135 });
        expect(second.blockIndex).toBe(3);
    });

    it('no usa como rival el modo demo, lo descartado ni lo que no trae bloques', () => {
        const done = session('2026-12-17', [[200, 600, 135]]);
        expect(summarizeSession({ ...done, status: 'discarded' })).toBeNull();
        expect(summarizeSession({ ...done, demo: true })).toBeNull();
        expect(isDemoSession({ dataPoints: [{ cadence: 88, heartRate: 135 }, { cadence: 88, heartRate: 135 }] })).toBe(true);
        expect(summarizeSession({ ...done, dataPoints: [{ power: 200 }] })).toBeNull();
        expect(summarizeSeries(undefined, 225)).toEqual([]);
    });
});

describe('elección del rival', () => {
    const history = [
        session('2026-12-26', [[180, 600, 125], [180, 600, 128], [180, 600, 130]]),
        session('2026-12-17', [[200, 600, 135], [200, 600, 140], [200, 600, 143]]),
        session('2026-12-03', [[213, 720, 140], [213, 720, 146]]),
    ].map(summarizeSession);

    it('para 2×20 a 200 W elige el día de 200 W, aunque haya otro más reciente', () => {
        const rival = pickRival(plan([200, 1200], [200, 1200]), history, NOW);
        expect(rival.date).toBe('2026-12-17');
        expect(rival.series.get(3).heartRate).toBe(140);
    });

    it('sin nada parecido no hay rival', () => {
        expect(pickRival(plan([300, 60]), history, NOW)).toBeNull();
        expect(pickRival([], history, NOW)).toBeNull();
    });
});

describe('duelo', () => {
    const point = { power: 200, heartRate: 140 };

    it('con los mismos vatios y menos pulso el rival va más lento, con un tope', () => {
        expect(rivalPower(point, 133)).toBeCloseTo(190);
        expect(rivalPower(point, 140)).toBe(200);
        expect(rivalPower(point, 60)).toBeCloseTo(176);
    });

    it('sin pulso rueda con sus vatios', () => {
        expect(rivalPower(point, null)).toBe(200);
        expect(rivalPower({ power: 200, heartRate: null }, 130)).toBe(200);
    });

    it('sigue la traza entre puntos y se queda en el último', () => {
        const trace = [{ t: 0, power: 100, heartRate: 100 }, { t: 10, power: 200, heartRate: 120 }];
        expect(traceAt(trace, 5)).toMatchObject({ power: 150, heartRate: 110 });
        expect(traceAt(trace, 99).power).toBe(200);
    });
});

describe('comparación y récords', () => {
    const one = (watts, seconds, heartRate) => summarizeSession(session('x', [[watts, seconds, heartRate]])).series[0];

    it('dice la diferencia de vatios y de pulso', () => {
        expect(compareSeries(one(200, 600, 131), one(200, 600, 135))).toBe('Mismos vatios · 4 lpm menos');
        expect(compareSeries(one(210, 600, 0), one(200, 600, 135))).toBe('10 W más');
    });

    it('el pulso solo cuenta con dos minutos o más tras el arranque', () => {
        expect(pulseUntil(one(245, 120, 150).trace, 120)).toBeNull();
    });

    it('récord de vatios, de pulso, o ninguno', () => {
        const others = [one(200, 600, 135), one(200, 620, 138)];
        expect(seriesRecord(one(206, 600, 140), others)).toBe('power');
        expect(seriesRecord(one(200, 600, 131), others)).toBe('pulse');
        expect(seriesRecord(one(200, 600, 134), others)).toBeNull();
        expect(seriesRecord(one(206, 1200, 140), others)).toBeNull();
    });
});
