import { describe, it, expect } from 'vitest';
import { updateRiderStance, visualCadence } from '../src/expedition/Cyclist.js';

describe('movimiento del ciclista', () => {
    const seconds = (cyclist, input, total) => {
        let standing = 0;
        for (let t = 0; t < total; t += 0.1) if (updateRiderStance(cyclist, { ...input, dt: 0.1 }) > 0.5) standing += 0.1;
        return standing;
    };

    it('en una serie dura se levanta a ratos y vuelve a sentarse', () => {
        const standing = seconds({}, { cadence: 90, power: 260, effort: 1.05 }, 240);
        expect(standing).toBeGreaterThan(20);
        expect(standing).toBeLessThan(70);
    });

    it('rodando suave va siempre sentado', () => {
        expect(seconds({}, { cadence: 90, power: 150, effort: 0.6 }, 300)).toBe(0);
    });

    it('subiendo a ritmo medio también se levanta', () => {
        expect(seconds({}, { grade: 5, cadence: 85, power: 190, effort: 0.8 }, 120)).toBeGreaterThan(5);
    });

    it('las piernas siguen la cadencia normal y frenan la inflada', () => {
        expect(visualCadence(85)).toBe(85);
        expect(visualCadence(138)).toBeLessThan(110);
        expect(visualCadence(138)).toBeGreaterThan(visualCadence(120));
        expect(visualCadence(undefined)).toBe(0);
    });
});
