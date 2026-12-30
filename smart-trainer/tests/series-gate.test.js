import { describe, it, expect } from 'vitest';
import { gateDistance, nextGate, formatDuration } from '../src/expedition/seriesGate.js';

describe('pórtico de serie', () => {
    it('se cruza al empezar la serie aunque el ciclista vaya más rápido o más lento de lo previsto', () => {
        for (const speed of [6, 9, 12]) {
            let distance = 1000;
            let previous = null;
            for (let remaining = 60; remaining > 0; remaining -= 0.1) {
                const gate = gateDistance({ distance, speed, remaining, planned: 1540 });
                // Se recoloca lejos y poco a poco: con menos de 20 s ya no se mueve.
                if (remaining < 19.9 && previous !== null) expect(Math.abs(gate - previous)).toBeLessThan(0.01);
                previous = gate;
                distance += speed * 0.1;
            }
            expect(Math.abs(gateDistance({ distance, speed, remaining: 0, planned: 1540 }) - previous)).toBeLessThan(1.5);
        }
    });

    it('lejos de la serie va donde dice el plan', () => {
        expect(gateDistance({ distance: 0, speed: 10, remaining: 300, planned: 2800 })).toBe(2800);
    });

    const series = [
        { number: 1, total: 2, start: 600, duration: 180, watts: 245 },
        { number: 2, total: 2, start: 960, duration: 75, watts: 0 },
    ];
    it('anuncia la serie siguiente y, al acabar todas, la meta', () => {
        expect(nextGate(series, 1500, 0)).toMatchObject({ title: 'Serie 1/2', subtitle: '245 W · 3 min', start: 600 });
        expect(nextGate(series, 1500, 700)).toMatchObject({ title: 'Serie 2/2', subtitle: '1:15' });
        expect(nextGate(series, 1500, 1000)).toMatchObject({ title: 'Meta', subtitle: '25 min', finish: true });
        expect(nextGate(series, 1500, 1500)).toBeNull();
    });

    it('si se salta el descanso no aparece un pórtico delante de la cara', () => {
        expect(nextGate(series, 1500, 598).title).toBe('Serie 2/2');
    });

    it('el pórtico ya puesto no desaparece en los últimos segundos', () => {
        expect(nextGate(series, 1500, 598, true).title).toBe('Serie 1/2');
        expect(nextGate(series, 1500, 600, true).title).toBe('Serie 2/2');
    });

    it('escribe la duración como se dice', () => {
        expect([600, 75, 45].map(formatDuration)).toEqual(['10 min', '1:15', '45 s']);
    });
});
