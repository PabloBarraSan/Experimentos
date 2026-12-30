import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { gluteOffset, hemHeight, shapeRider, thighWeight } from '../src/expedition/riderShape.js';
import { updateRiderStance, visualCadence } from '../src/expedition/Cyclist.js';

const at = (x, y, z) => new THREE.Vector3(x, y, z);

describe('forma del ciclista', () => {
    it('el maillot sube más por la espalda que por el vientre', () => {
        expect(hemHeight(-0.2)).toBeGreaterThan(hemHeight(0.2));
    });

    it('los glúteos salen hacia atrás, iguales a los dos lados, y dejan el centro y la espalda como estaban', () => {
        const left = gluteOffset(at(0.082, 0.925, -0.085)).clone();
        const right = gluteOffset(at(-0.082, 0.925, -0.085)).clone();
        expect(left.z).toBeLessThan(-0.02);
        expect(right.z).toBeCloseTo(left.z);
        expect(right.x).toBeCloseTo(-left.x);
        expect(gluteOffset(at(0, 0.925, -0.085)).length()).toBeCloseTo(0);
        expect(gluteOffset(at(0.08, 1.25, -0.085)).length()).toBeLessThan(0.001);
    });

    it('la pelvis manda arriba y el muslo abajo, sin saltos', () => {
        expect(thighWeight(at(0.1, 1.02, -0.08))).toBe(0);
        expect(thighWeight(at(0.1, 0.75, -0.08))).toBe(1);
        let previous = 0;
        for (let y = 1; y > 0.75; y -= 0.005) {
            const weight = thighWeight(at(0.1, y, -0.08));
            expect(weight).toBeGreaterThanOrEqual(previous);
            expect(weight - previous).toBeLessThan(0.06);
            previous = weight;
        }
    });

    it('no toca un modelo sin esas piezas', () => {
        expect(shapeRider(new THREE.Group())).toBe(false);
    });
});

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
