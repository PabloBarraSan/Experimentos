import { describe, expect, it } from 'vitest';
import {
    bucketSamples, clockText, comparePeriods, groupByMonth, powerBests, spanText, summarizeForHistory, weeklyLoad,
} from '../src/history/historyData.js';

const now = new Date(2026, 11, 30, 12); // miércoles
const item = (date, extra = {}) => ({ date, seconds: 3600, tss: 50, load: [1800, 1500, 300], curve: {}, ...extra });
const points = (count, extra = {}) => Array.from({ length: count }, (_, i) => ({ timestamp: i * 1000, elapsedSeconds: i, power: 150, cadence: 80 + (i % 3), heartRate: 120, ...extra }));

describe('historial', () => {
    it('las semanas van de lunes a domingo y acaban en la actual', () => {
        const weeks = weeklyLoad([item(new Date(2026, 11, 28, 0, 5)), item(new Date(2026, 11, 27, 23, 55)), item(new Date(2026, 5, 1))], 12, now);
        expect(weeks).toHaveLength(12);
        expect(weeks[11]).toMatchObject({ sessions: 1, load: [1800, 1500, 300] });
        expect(weeks[10].sessions).toBe(1);
        expect(weeks.reduce((sum, week) => sum + week.sessions, 0)).toBe(2);
    });

    it('compara las 4 últimas semanas con las 4 anteriores', () => {
        const day = (days) => new Date(now.getTime() - days * 86400000);
        const { current, previous } = comparePeriods([item(day(1)), item(day(27)), item(day(28)), item(day(60))], 28, now);
        expect([current.sessions, previous.sessions]).toEqual([2, 1]);
    });

    it('guarda la mejor marca de cada duración y, a igualdad, la primera vez', () => {
        const first = item(new Date(2026, 10, 1), { curve: { 60: 300, 300: 240 } });
        const later = item(new Date(2026, 11, 1), { curve: { 60: 300, 300: 250, 600: 0 } });
        const bests = powerBests([later, first]);
        expect(bests.map((best) => [best.seconds, best.watts])).toEqual([[60, 300], [300, 250]]);
        expect(bests[0].item).toBe(first);
    });

    it('agrupa por mes sin mezclar años', () => {
        expect(groupByMonth([item(new Date(2026, 11, 2)), item(new Date(2026, 11, 1)), item(new Date(2025, 11, 1))]).map((month) => month.items.length)).toEqual([2, 1]);
    });

    it('un corte sin muestras queda como hueco y el muestreo lento no', () => {
        const cut = points(1200).filter((point) => point.elapsedSeconds < 400 || point.elapsedSeconds > 600);
        expect(bucketSamples(cut, 100).buckets.filter((bucket) => !bucket).length).toBeGreaterThan(10);
        const slow = points(60).map((point) => ({ ...point, elapsedSeconds: point.elapsedSeconds * 1.1 }));
        expect(bucketSamples(slow, 320).buckets.every(Boolean)).toBe(true);
        expect(bucketSamples([], 96).buckets).toEqual([]);
    });

    it('resume una sesión, marca las demo y descarta las que no terminaron', () => {
        const session = { id: 'a', status: 'completed', date: now.toISOString(), duration: 600, ftp: 200, dataPoints: points(600), metrics: { power: { avg: 150 }, zones: { z1: 10, z2: 20, z3: 5, z6: 1, z7: 2 } } };
        expect(summarizeForHistory(session)).toMatchObject({ id: 'a', demo: false, load: [30, 5, 3], watts: 150 });
        expect(summarizeForHistory({ ...session, demo: true }).demo).toBe(true);
        expect(summarizeForHistory({ ...session, status: 'discarded' })).toBeNull();
        expect(summarizeForHistory({ ...session, metrics: null })).toBeNull();
    });

    it('escribe los tiempos', () => {
        expect([3900, 2700, 0].map(spanText)).toEqual(['1 h 05 min', '45 min', '0 min']);
        expect([3500, 3900, 5].map(clockText)).toEqual(['58:20', '1:05:00', '0:05']);
    });
});
