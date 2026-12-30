import { describe, expect, it } from 'vitest';
import {
    compareSeries, drawnGap, hasOnlyDemoData, isDemoSession, pickRival, pulseCounts, pulseUntil, rivalPoint, rivalPower, seriesRecord, summarizeSeries, summarizeSession,
} from '../src/game/RivalService.js';
import { createTelemetryPipeline } from '../src/telemetry/TelemetryPipeline.js';
import { stepSpeed } from '../src/ride/RidePhysics.js';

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
        // Continuar en demo una sesión real no debe impedir que se suba lo pedaleado.
        expect(hasOnlyDemoData({ ...done, demo: true })).toBe(false);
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
        const rival = pickRival(plan([200, 1200], [200, 1200]), history, 225, NOW);
        expect(rival.date).toBe('2026-12-17');
        expect(rival.series.get(3).heartRate).toBe(140);
    });

    it('sin nada parecido no hay rival', () => {
        expect(pickRival(plan([300, 60]), history, 225, NOW)).toBeNull();
        expect(pickRival([], history, 225, NOW)).toBeNull();
    });
});

describe('emparejar un entrenamiento consigo mismo', () => {
    it('gana el día igual aunque ayer hubiera una sola serie, y no se repite rival', () => {
        const three = [[200, 600, 140], [200, 600, 143], [200, 600, 146]];
        const days = [session('2026-12-29', [[200, 600, 130]]), session('2026-12-20', three)].map(summarizeSession);
        const rival = pickRival(plan([200, 600], [200, 600], [200, 600]), days, 225, NOW);
        expect(rival.date).toBe('2026-12-20');
        expect([...rival.series.values()].map((item) => item.heartRate)).toEqual([140, 143, 146]);
        const short = pickRival(plan([200, 600], [200, 600], [200, 600]), [summarizeSession(session('2026-12-20', three.slice(0, 2)))], 225, NOW);
        expect([...short.series.keys()]).toEqual([1, 3]);
    });

    it('cada serie encuentra la suya aunque haya activaciones, rampas y segundos de más o de menos', () => {
        const items = [[270, 30], [270, 30], [250, 300], [250, 300], [250, 300]];
        for (const jitter of [-1, 0, 1]) {
            const past = summarizeSession(session('2026-12-20', items.map(([watts, seconds]) => [watts, seconds + jitter, 150])));
            const rival = pickRival(plan(...items), [past], 225, NOW);
            items.forEach((_, index) => expect(rival.series.get(index * 2 + 1).blockIndex).toBe(index * 2 + 1));
        }
    });

    it('una rampa no cuenta como serie y un esfuerzo libre solo vale como marca', () => {
        const ramp = Array.from({ length: 300 }, (_, s) => ({ elapsedSeconds: s, blockIndex: 0, power: 160 + s / 4, targetPower: 160 + s / 4 }));
        expect(summarizeSeries(ramp, 200)).toEqual([]);
        const free = Array.from({ length: 480 }, (_, s) => ({ elapsedSeconds: s, blockIndex: 0, power: 240, targetPower: null }));
        const [effort] = summarizeSeries(free, 225);
        expect(effort.free).toBe(true);
        expect(pickRival(plan([240, 480]), [{ date: '2026-12-20', series: [effort] }], 225, NOW)).toBeNull();
        expect(seriesRecord({ ...effort, watts: 230 }, [effort])).toBeNull();
    });
});

describe('duelo', () => {
    const point = { t: 300, power: 200, heartRate: 140 };

    it('el pulso no cuenta en el primer minuto ni en las series cortas', () => {
        expect(rivalPower({ ...point, t: 30 }, 120)).toBe(200);
        expect(pulseCounts(120)).toBe(false);
        expect(pulseCounts(180)).toBe(true);
    });

    it('en una serie de 20 min el rival sigue a la vista aunque la diferencia real sea grande', () => {
        const ride = (power, seconds) => {
            let speed = 5;
            let distance = 0;
            for (let t = 0; t < seconds; t += 0.05) {
                speed = stepSpeed(speed, { power, grade: 4.5, mass: 78, cda: 0.32, dt: 0.05 });
                distance += speed * 0.05;
            }
            return distance;
        };
        const gap = ride(200, 1200) - ride(rivalPower(point, 136), 1200);
        expect(gap).toBeGreaterThan(30);
        expect(drawnGap(gap)).toBeLessThan(2.5);
        expect(drawnGap(-gap)).toBeGreaterThan(-28.1);
        expect(drawnGap(0)).toBeCloseTo(0);
        expect(drawnGap(3)).toBeGreaterThan(drawnGap(2));
    });

    it('con los mismos vatios y menos pulso el rival va más lento, con un tope', () => {
        expect(rivalPower(point, 133)).toBeCloseTo(190);
        expect(rivalPower(point, 140)).toBe(200);
        expect(rivalPower(point, 60)).toBeCloseTo(176);
    });

    it('sin pulso rueda con sus vatios', () => {
        expect(rivalPower(point, null)).toBe(200);
        expect(rivalPower({ power: 200, heartRate: null }, 130)).toBe(200);
    });

    it('repetir la misma serie acaba en empate, sea como sea el arranque', () => {
        for (const [from, ramp] of [[100, 0.1], [100, 3], [80, 15], [230, 3]]) {
            const power = (t) => from + (210 - from) * Math.max(0, Math.min(1, t / ramp));
            const points = Array.from({ length: 600 }, (_, s) => ({ elapsedSeconds: s, blockIndex: 1, power: power(s), targetPower: 210 }));
            const { trace } = summarizeSeries(points, 225)[0];
            const pipeline = createTelemetryPipeline();
            const road = { grade: 3, mass: 80, cda: 0.32, dt: 0.05 };
            const speeds = [6, 6];
            let shown = from;
            let gap = 0;
            for (let i = -100; i < 12000; i += 1) {
                const t = i * 0.05;
                if (i % 5 === 0) shown = pipeline.ingest({ power: power(t) }, 1e6 + t * 1000).display.power;
                if (i < 0) continue;
                speeds[0] = stepSpeed(speeds[0], { ...road, power: shown });
                speeds[1] = stepSpeed(speeds[1], { ...road, power: rivalPoint(trace, t, from).power });
                gap += (speeds[0] - speeds[1]) * 0.05;
            }
            expect(Math.abs(gap), `${from} W, ${ramp} s`).toBeLessThan(0.6);
        }
    });
});

describe('pulsómetro cortado', () => {
    const withPulse = (valid) => summarizeSeries(Array.from({ length: 600 }, (_, s) => ({
        elapsedSeconds: s, blockIndex: 0, power: 200, targetPower: 200, heartRate: valid(s) ? 130 : 0,
    })), 225)[0].heartRate;

    it('unas pocas lecturas sueltas o un rato corto no bastan para comparar el pulso', () => {
        expect(withPulse((s) => s % 5 === 0)).toBeNull();
        expect(withPulse((s) => s < 200)).toBeNull();
        expect(withPulse((s) => s < 480)).toBe(130);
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
