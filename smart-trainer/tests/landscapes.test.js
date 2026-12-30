import { describe, it, expect } from 'vitest';
import { LANDSCAPES, landscapeFor, peakIntensity, workoutSeries } from '../src/expedition/landscapes.js';
import { planToWorkout } from '../src/workouts/planConverter.js';
import { expandBlocks } from '../src/workouts/model.js';
import { getAllPresets } from '../src/workouts/presets.js';

const plan = (id, percent, { sets = 3, seconds = 600, rest = 240 } = {}) => planToWorkout({
    id,
    name: 'Entreno',
    sessionType: 'x',
    structure: [
        { type: 'warmup', durationSec: 600, target: { value: 50, valueEnd: 75 } },
        { type: 'interval', durationSec: seconds, target: { value: percent }, repeat: sets, restSec: rest, restTarget: { value: 55 } },
        { type: 'cooldown', durationSec: 420, target: { value: 60 } },
    ],
});
const ids = Array.from({ length: 60 }, (_, index) => `6b266f0d5eed79a32b65c${(index * 37 + 256).toString(16)}`);
const variety = (percent) => new Set(ids.map((id) => landscapeFor(plan(id, percent))));

describe('paisaje de cada entrenamiento', () => {
    it('el mismo entreno siempre se rueda en el mismo sitio', () => {
        expect(landscapeFor(plan('a1', 80))).toBe(landscapeFor(plan('a1', 80)));
    });

    it('entrenos distintos del plan varían de paisaje, y todos existen', () => {
        for (const percent of [65, 80]) expect(variety(percent).size).toBe(3);
        expect(variety(95).size).toBe(4);
        expect(variety(110).size).toBe(2);
        for (const percent of [65, 80, 95, 110]) variety(percent).forEach((id) => expect(LANDSCAPES[id]).toBeTruthy());
    });

    it('lo duro va a la montaña y el rodaje no', () => {
        expect([...variety(109)].sort()).toEqual(['alpine', 'north']);
        expect(variety(65).has('alpine')).toBe(false);
    });

    it('sin bloques ni id no falla', () => {
        expect(LANDSCAPES[landscapeFor(null)]).toBeTruthy();
        expect(LANDSCAPES[landscapeFor({ blocks: [] })]).toBeTruthy();
    });

    it('las misiones apuntan a un paisaje que existe', () => {
        getAllPresets().filter((workout) => workout.mission).forEach(({ mission }) => expect(LANDSCAPES[mission.world]).toBeTruthy());
    });

    it('la intensidad es la que se sostiene un minuto, no la de un sprint suelto', () => {
        expect(peakIntensity(plan('a', 150, { sets: 1, seconds: 10 }), 225)).toBeLessThan(0.7);
        expect(peakIntensity(plan('a', 95), 225)).toBeCloseTo(0.95, 1);
    });
});

describe('series del entrenamiento', () => {
    it('numera las series y calcula cuándo empieza cada una', () => {
        const series = workoutSeries(expandBlocks(plan('a', 80).blocks), 225);
        expect(series.map(({ number, total, start, watts }) => [number, total, start, watts]))
            .toEqual([[1, 3, 600, 180], [2, 3, 1440, 180], [3, 3, 2280, 180]]);
    });

    it('un rodaje sin series no tiene ninguna', () => {
        expect(workoutSeries([{ type: 'steady', duration: 1800, targetType: 'power_ftp', targetValue: 65, targetValueEnd: null }], 225)).toEqual([]);
    });
});
