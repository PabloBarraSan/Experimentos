/**
 * landscapes - Paisajes de la expedición y cuál le toca a cada entrenamiento.
 *
 * Las misiones traen su mundo; los demás entrenamientos (los del plan de training-app y la biblioteca) reciben uno
 * según lo duro que sea su bloque más intenso y su id: el mismo entreno se rueda siempre en el mismo sitio, y dos
 * entrenos distintos rara vez se parecen.
 * Smart Trainer - Virtual Cycling
 */

import { expandBlocks, getTargetAtTime, BLOCK_TYPES } from '../workouts/model.js';

/**
 * sky/fog: cénit y horizonte. sun: dirección y color de la luz (z > 0 es de cara: la ruta avanza hacia +Z).
 * ridge: cordillera del horizonte (alturas en grados, línea de nieve en fracción de la altura; 1 = sin nieve).
 */
export const LANDSCAPES = {
    aurora: {
        title: 'Valle de Aurora', terrain: 'Valle · Puerto',
        ground: 0x7c9c4a, shoulder: 0xb3a88c, rock: [0.1, 0.07, 0.55],
        sky: 0x3f86cf, fog: 0xbdd6e4, fogDensity: 0.0021, clouds: 0.47,
        sun: { direction: [-0.72, 0.62, -0.3], color: 0xfff0d2, intensity: 2.7 }, hemi: 1.75,
        ridge: { far: 0x7d9ab4, near: 0x5f8068, farHeight: 9, nearHeight: 3.6, snow: 0.58 },
        relief: 1.2, sideRelief: 26, trees: ['tree'], treeDensity: 0.62,
        round: [0x5f8a3a, 0x739a42, 0x4f7a3c, 0x86a648], conifer: [0x2f5f3c, 0x386a43, 0x2a5638],
    },
    mist: {
        title: 'Bosque de Bruma', terrain: 'Bosque · Colinas',
        ground: 0x64865a, shoulder: 0x98937f, rock: [0.3, 0.05, 0.42],
        sky: 0x7d9aa6, fog: 0xb9c8c6, fogDensity: 0.0062, clouds: 0.36,
        sun: { direction: [-0.6, 0.7, -0.2], color: 0xf4ead6, intensity: 2.2 }, hemi: 1.9,
        ridge: { far: 0x93a6a8, near: 0x748d86, farHeight: 7, nearHeight: 4.2, snow: 1 },
        relief: 1.1, sideRelief: 20, trees: ['pine_tree'], treeDensity: 0.85,
        round: [0x55783f, 0x638546, 0x4c6d3c], conifer: [0x2b5442, 0x34604a, 0x264b3c],
    },
    north: {
        title: 'Cumbres del Norte', terrain: 'Puerto · Nieve',
        ground: 0xe3eaf0, shoulder: 0xb9bec2, rock: [0.6, 0.06, 0.5],
        sky: 0x4a86c8, fog: 0xcfdfeb, fogDensity: 0.0023, clouds: 0.5,
        sun: { direction: [-0.75, 0.5, -0.3], color: 0xffecd0, intensity: 2.3 }, hemi: 1.7,
        ridge: { far: 0x7f9cbd, near: 0x6d86a0, farHeight: 12, nearHeight: 5, snow: 0.3 },
        relief: 1.45, sideRelief: 36, trees: ['pine_tree'], treeDensity: 0.55,
        round: [0x7d8a7a, 0x8a9684], conifer: [0x3a6152, 0x466e5e, 0x2f5548],
    },
    autumn: {
        title: 'Bosque de Otoño', terrain: 'Bosque · Toboganes',
        ground: 0x9a934a, shoulder: 0xb09a76, rock: [0.08, 0.1, 0.48],
        sky: 0x5b93c6, fog: 0xdcd2bd, fogDensity: 0.0026, clouds: 0.5,
        sun: { direction: [-0.8, 0.45, -0.2], color: 0xffdca6, intensity: 2.8 }, hemi: 1.65,
        ridge: { far: 0x93a0ae, near: 0x957f56, farHeight: 7, nearHeight: 4.4, snow: 1 },
        relief: 1.15, sideRelief: 24, trees: ['tree'], treeDensity: 0.85,
        round: [0xb87a30, 0xa65a30, 0xc29a42, 0x8e4530, 0x8a8a40], conifer: [0x3f6138, 0x4a6b3c],
    },
    alpine: {
        title: 'Puerto de Alta Montaña', terrain: 'Puerto · Roca',
        ground: 0x92a05c, shoulder: 0xb7ae9c, rock: [0.09, 0.03, 0.62],
        sky: 0x2f74c4, fog: 0xc3d8e8, fogDensity: 0.0017, clouds: 0.54,
        sun: { direction: [-0.7, 0.66, -0.35], color: 0xfff4e0, intensity: 2.8 }, hemi: 1.6,
        ridge: { far: 0x7890ae, near: 0x7d8676, farHeight: 13, nearHeight: 5, snow: 0.5 },
        relief: 1.75, sideRelief: 46, trees: ['pine_tree'], treeDensity: 0.26, rocks: 2.4,
        round: [0x74893f, 0x83944a], conifer: [0x335c40, 0x3e6848],
    },
    olive: {
        title: 'Olivares del Sur', terrain: 'Colinas · Secano',
        ground: 0xc2aa62, shoulder: 0xc9b48c, rock: [0.1, 0.16, 0.62],
        sky: 0x4a90d2, fog: 0xf0d9b8, fogDensity: 0.0022, clouds: 0.6,
        sun: { direction: [-0.85, 0.42, 0.12], color: 0xffd79a, intensity: 2.8 }, hemi: 1.6,
        ridge: { far: 0xa79db0, near: 0xb09a6c, farHeight: 6, nearHeight: 3.4, snow: 1 },
        relief: 1.1, sideRelief: 24, trees: ['olive_tree'], treeDensity: 0.5,
        round: [0x93a268, 0xa1ad72, 0x84945c], conifer: [0x2f5236, 0x38603d],
    },
};

// Cuanto más duro el entreno, más montaña.
const POOLS = [
    { upTo: 0.76, ids: ['aurora', 'olive', 'mist'] },          // rodaje y zona 2
    { upTo: 0.87, ids: ['autumn', 'olive', 'aurora'] },        // tempo
    { upTo: 1.03, ids: ['autumn', 'alpine', 'olive', 'north'] },// sweet spot y umbral
    { upTo: Infinity, ids: ['north', 'alpine'] },              // VO2max y sprints
];

/** Mayor potencia objetivo (fracción de FTP) que se sostiene al menos `minSeconds` en total. */
export function peakIntensity(workout, ftp = 200, minSeconds = 60) {
    const safeFtp = Math.max(50, Number(ftp) || 200);
    const efforts = expandBlocks(workout?.blocks || [])
        .filter((block) => block.duration > 0)
        .map((block) => {
            const watts = (elapsed) => Number(getTargetAtTime(block, elapsed, safeFtp).power) || 0;
            // En una rampa cuenta la media: su final solo se toca un instante.
            return { seconds: block.duration, intensity: (watts(0) + watts(block.duration)) / (2 * safeFtp) };
        })
        .sort((a, b) => b.intensity - a.intensity);
    let seconds = 0;
    for (const effort of efforts) {
        seconds += effort.seconds;
        if (seconds >= minSeconds) return effort.intensity;
    }
    return efforts[0]?.intensity || 0;
}

/** Paisaje (clave de LANDSCAPES) de un entrenamiento sin misión propia. */
export function landscapeFor(workout, ftp) {
    const intensity = peakIntensity(workout, ftp);
    const { ids } = POOLS.find((pool) => intensity < pool.upTo);
    return ids[hashString(String(workout?.id || workout?.name || '')) % ids.length];
}

/** Bloques que cuentan como serie, con su número: { blockIndex, start, number, total }. */
export function workoutSeries(blocks, ftp, powerScale = 1) {
    const series = [];
    let start = 0;
    (blocks || []).forEach((block, blockIndex) => {
        const watts = Number(getTargetAtTime(block, 0, ftp).power) || 0;
        const isWork = block.type === BLOCK_TYPES.INTERVAL
            || (block.type === BLOCK_TYPES.STEADY && watts >= ftp * 0.76);
        if (isWork && block.duration >= 30) series.push({ blockIndex, start, duration: block.duration, watts: Math.round(watts * powerScale) });
        start += block.duration;
    });
    return series.map((item, index) => ({ ...item, number: index + 1, total: series.length }));
}

/** Semilla estable (FNV-1a). */
export function hashString(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
        hash ^= text.charCodeAt(index);
        hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
}
