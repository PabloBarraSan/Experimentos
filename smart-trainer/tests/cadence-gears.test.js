import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ASSUMED_RATIO, getCadenceGear, measureCalibration, saveCadenceCalibration, scaleForGear, setCadenceGear } from '../src/utils/cadenceGears.js';
import { loadSettings, updateSettings } from '../src/storage/settings.js';

beforeEach(() => {
    const store = new Map();
    vi.stubGlobal('localStorage', { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: (k) => store.delete(k) });
});
const flat = (raw, n = 40) => Array.from({ length: n }, () => ({ raw }));

describe('cadencia por marcha', () => {
    it('sin marcha elegida no corrige ni toca el factor que ya hubiera', () => {
        updateSettings({ trainer: { cadenceScale: 0.7 } });
        expect(getCadenceGear().source).toBe('none');
        expect(loadSettings().trainer.cadenceScale).toBe(0.7);
    });

    it('sin calibrar estima por los dientes: con 38x11 el D100 marca el doble', () => {
        expect(ASSUMED_RATIO).toBeCloseTo(1.716, 2);
        const { scale, source } = scaleForGear({ chainring: 38, sprocket: 11 });
        expect(source).toBe('estimated');
        expect(scale).toBeCloseTo(0.5, 2);
    });

    it('calibrar una marcha la aplica y deja calculadas las demás', () => {
        const gear = { chainring: 38, sprocket: 11 };
        const result = measureCalibration(flat(130), 65);
        expect(result).toMatchObject({ ok: true, scale: 0.5, raw: 130 });
        saveCadenceCalibration(gear, { ...result, rpm: 65 });
        expect(loadSettings().trainer.cadenceScale).toBe(0.5);
        const easier = setCadenceGear({ chainring: 38, sprocket: 22 });
        expect(easier).toMatchObject({ source: 'derived', from: '38x11', scale: 1 });
        expect(loadSettings().trainer.cadenceScale).toBe(1);
        expect(setCadenceGear(gear)).toMatchObject({ source: 'measured', scale: 0.5 });
    });

    it('no guarda medidas con pocos datos, ritmo irregular o fuera de rango', () => {
        expect(measureCalibration(flat(130, 5), 65).ok).toBe(false);
        expect(measureCalibration([...flat(100, 20), ...flat(140, 20)], 65).ok).toBe(false);
        expect(measureCalibration(flat(400), 60).ok).toBe(false);
        expect(measureCalibration(flat(0), 60).ok).toBe(false);
    });
});
