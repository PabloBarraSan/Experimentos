/**
 * RideDecor - Árboles, arbustos y rocas a los lados de la carretera del ride.
 *
 * La ruta puede medir 100+ km, así que solo se genera una ventana deslizante
 * alrededor del ciclista, dividida en celdas de 20 m de ruta. Cada celda se
 * genera de forma determinista (semilla de ruta + índice de celda) y se
 * cachea mientras está en la ventana: al avanzar solo se calculan las celdas
 * nuevas (con presupuesto por frame) y se reescriben las matrices de unos
 * pocos InstancedMesh de capacidad fija. No se crean geometrías por frame.
 * Smart Trainer - Virtual Cycling
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm, hash2, smoothstep } from '../../expedition/scene/noise.js';
import {
    buildConiferFoliage, buildCrown, buildFarTree, buildGrassTuft, buildRock, buildTrunk, createRandom, finalize, withColor,
} from '../../expedition/scene/vegetation.js';

const CELL = 20;            // metros de ruta por celda
const BEHIND = 150;         // metros de ventana por detrás del ciclista
const AHEAD = 550;          // metros de ventana por delante
const CELLS_PER_FRAME = 2;  // celdas nuevas que se calculan por frame

// Capacidad máxima de instancias por tipo (limita el coste de render)
const CAPACITY = { conifer: 420, round: 420, bush: 220, rock: 220 };

// Decorado detallado (expedición): lo que está a menos de NEAR_AHEAD metros usa mallas con más detalle y da sombra;
// lo demás, versiones ligeras sin sombra. Los tipos «near» comparten colores con su versión lejana.
const NEAR_AHEAD = 90;
const DETAILED_CAPACITY = { coniferNear: 110, roundNear: 110, conifer: 420, round: 420, bush: 220, rock: 260, grass: 900 };
const GRASS_AHEAD = 80;

const TREE_OBJECTS = ['tree', 'pine_tree', 'palm', 'olive_tree'];

/** Copa redondeada: blobs de icosaedro con normales radiales y sombreado por altura */
function buildBlob(cx, cy, cz, radius, squash) {
    const geometry = new THREE.IcosahedronGeometry(1, 1);
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const dir = new THREE.Vector3();
    for (let i = 0; i < position.count; i++) {
        dir.set(position.getX(i), position.getY(i), position.getZ(i)).normalize();
        const lump = 0.9 + hash2(Math.round(dir.x * 9) + cx * 3, Math.round(dir.z * 9) + cy) * 0.2;
        position.setXYZ(i,
            cx + dir.x * radius * lump,
            cy + dir.y * radius * squash * lump,
            cz + dir.z * radius * lump);
        normal.setXYZ(i, dir.x, dir.y, dir.z);
    }
    return withColor(finalize(geometry), (x, y) => {
        const shade = 0.55 + 0.45 * smoothstep(cy - radius, cy + radius, y);
        return [shade, shade, shade * 0.94];
    });
}

function buildRoundFoliage() {
    return mergeGeometries([
        buildBlob(0, 3.6, 0, 1.7, 0.9),
        buildBlob(-1.0, 3.0, 0.3, 1.15, 0.9),
        buildBlob(1.0, 3.1, -0.25, 1.2, 0.9),
        buildBlob(0.15, 4.5, 0.1, 1.1, 0.9),
    ]);
}

function buildBushGeometry() {
    return buildBlob(0, 0.55, 0, 1, 0.75);
}

/** Pino con tronco, en una sola malla (el tronco va en color de vértice). */
function buildConifer(options) {
    const trunk = withColor(buildTrunk(1.9, 0.12, 0.2, new THREE.Color(1, 1, 1)), () => [0.85, 0.42, 0.42]);
    return mergeGeometries([buildConiferFoliage(options), trunk]);
}

/** Copa de frondosa hecha de muchos cúmulos, con las normales de una copa única. */
function buildDetailedCrown(detail) {
    const blobs = [
        { x: 0, y: 3.9, z: 0, r: 1.45, sx: 1, sy: 0.92 },
        { x: -1.15, y: 3.35, z: 0.3, r: 1.0, sx: 1, sy: 0.85 },
        { x: 1.1, y: 3.45, z: -0.25, r: 1.05, sx: 1, sy: 0.85 },
        { x: 0.25, y: 4.95, z: 0.15, r: 1.0, sx: 1, sy: 0.9 },
        { x: -0.4, y: 3.2, z: -1.1, r: 0.95, sx: 1, sy: 0.85 },
        { x: 0.45, y: 3.3, z: 1.1, r: 0.95, sx: 1, sy: 0.85 },
    ];
    return buildCrown(detail > 0 ? blobs : blobs.slice(0, 4), new THREE.Vector3(0, 3.7, 0), 2.4, detail);
}

/** Moteado de hojas en el fragmento: rompe las caras planas sin añadir triángulos. */
function addLeafDapple(material) {
    material.onBeforeCompile = (shader) => {
        shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vLeaf;')
            .replace('#include <begin_vertex>', `#include <begin_vertex>
                vLeaf = (instanceMatrix * vec4(position, 1.0)).xyz;`);
        shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', `#include <common>
                varying vec3 vLeaf;
                float leafHash(vec2 p) { p = fract(p * vec2(0.1031, 0.1137)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x * 7.13); }
                float leafNoise(vec2 p) {
                    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
                    return mix(mix(leafHash(i), leafHash(i + vec2(1.0, 0.0)), f.x),
                               mix(leafHash(i + vec2(0.0, 1.0)), leafHash(i + vec2(1.0, 1.0)), f.x), f.y);
                }`)
            .replace('#include <color_fragment>', `#include <color_fragment>
                float leafFade = 1.0 - smoothstep(35.0, 110.0, length(vViewPosition));
                if (leafFade > 0.0) {
                    // Dos planos cruzados: con uno solo el moteado se estira en vetas.
                    float leaf = leafNoise(vLeaf.xy * 5.5) * 0.5 + leafNoise(vLeaf.zy * 6.5 + 17.0) * 0.5;
                    diffuseColor.rgb *= mix(1.0, 0.35 + leaf * 1.3, leafFade);
                }`);
    };
}

export class RideDecor {
    /**
     * @param {THREE.Scene} scene
     * @param {RideTerrain} terrain - Consulta de altura/distancia a la ruta
     * @param {{ detailed?: boolean }} [options] - detailed: árboles con detalle cerca y ligeros lejos, y hierba en el
     *   borde de la carretera (expedición)
     */
    constructor(scene, terrain, { detailed = false } = {}) {
        this.detailed = detailed;
        this.capacity = detailed ? DETAILED_CAPACITY : CAPACITY;
        this.scene = scene;
        this.terrain = terrain;
        this.group = new THREE.Group();
        scene.add(this.group);

        this.curve = null;
        this.length = 0;
        this.seed = 0;
        this.cache = new Map();     // índice de celda -> placements
        this.stale = new Set();     // celdas que siguen dibujándose pero hay que recalcular (curva cambiada)
        this.firstCell = null;
        this.lastCell = null;
        this.needsFill = true;
        this.needsFullWindow = true;

        this.flags = { conifers: 0, rounds: 0, bushes: false, density: 0.5 };
        this.palettes = null;

        this.tmpPoint = new THREE.Vector3();
        this.tmpTangent = new THREE.Vector3();
        this.dummy = new THREE.Object3D();
        this.color = new THREE.Color();

        // Materiales y geometrías compartidos
        this.disposables = [];
        const foliageMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
        const barkMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 });
        const rockMaterial = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96 });
        this.disposables.push(foliageMaterial, barkMaterial, rockMaterial);

        if (detailed) {
            const lit = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0, side: THREE.DoubleSide });
            addLeafDapple(lit);
            const grassMaterial = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
            // Las briznas se iluminan como el suelo por las dos caras.
            grassMaterial.onBeforeCompile = (shader) => {
                shader.fragmentShader = shader.fragmentShader.replace(
                    '#include <normal_fragment_begin>',
                    THREE.ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0'),
                );
            };
            this.disposables.push(lit, grassMaterial);
            const trunk = buildTrunk(3.1, 0.12, 0.25, new THREE.Color(0x7a6148));
            const capacity = this.capacity;
            this.kinds = {
                coniferNear: [this._makeMesh(buildConifer({ tiers: 7, radial: 10, rows: 2 }), lit, capacity.coniferNear, true, true)],
                roundNear: [
                    this._makeMesh(buildDetailedCrown(2), lit, capacity.roundNear, true, true),
                    this._makeMesh(trunk, barkMaterial, capacity.roundNear, false, true),
                ],
                conifer: [this._makeMesh(buildConifer({ tiers: 5, radial: 7, rows: 1 }), lit, capacity.conifer, true, false)],
                round: [
                    this._makeMesh(buildDetailedCrown(1), foliageMaterial, capacity.round, true, false),
                    this._makeMesh(trunk, barkMaterial, capacity.round, false, false),
                ],
                bush: [this._makeMesh(buildBushGeometry(), lit, capacity.bush, true, false)],
                rock: [this._makeMesh(buildRock(), rockMaterial, capacity.rock, true, true)],
                grass: [this._makeMesh(buildGrassTuft(7), grassMaterial, capacity.grass, true, false)],
            };
            return;
        }

        const roundTrunk = buildTrunk(2.8, 0.1, 0.22, new THREE.Color(0x6e5640));

        this.kinds = {
            conifer: [this._makeMesh(buildFarTree(), foliageMaterial, CAPACITY.conifer, true, true)],
            round: [
                this._makeMesh(buildRoundFoliage(), foliageMaterial, CAPACITY.round, true, true),
                this._makeMesh(roundTrunk, barkMaterial, CAPACITY.round, false, true),
            ],
            bush: [this._makeMesh(buildBushGeometry(), foliageMaterial, CAPACITY.bush, true, false)],
            rock: [this._makeMesh(buildRock(), rockMaterial, CAPACITY.rock, true, true)],
        };
    }

    _makeMesh(geometry, material, capacity, colored, castShadow) {
        const mesh = new THREE.InstancedMesh(geometry, material, capacity);
        mesh.count = 0;
        mesh.frustumCulled = false; // las instancias se reescriben: la esfera inicial no vale
        mesh.castShadow = castShadow;
        mesh.receiveShadow = false;
        if (colored) mesh.setColorAt(0, new THREE.Color(1, 1, 1)); // reserva el buffer de color
        this.group.add(mesh);
        this.disposables.push(geometry);
        return { mesh, colored };
    }

    /**
     * @param {Object} route - { curve, length, seed }
     */
    setRoute({ curve, length, seed }) {
        this.curve = curve;
        this.length = length;
        this.seed = seed >>> 0;
        this._reset();
    }

    /**
     * Sustituye la curva sin vaciar el decorado: la curva nueva coincide con la anterior hasta `fromMeters`
     * (replanificación en directo). Las celdas siguientes se recalculan poco a poco y, mientras tanto, se sigue
     * dibujando su versión anterior.
     * @param {Object} route - { curve, length }
     * @param {number} fromMeters - Metros de arco desde los que la curva ha cambiado
     */
    updateCurve({ curve, length }, fromMeters) {
        this.curve = curve;
        this.length = length;
        const firstStale = Math.max(0, Math.floor(fromMeters / CELL));
        for (const key of this.cache.keys()) {
            if (key >= firstStale) this.stale.add(key);
        }
    }

    /**
     * Densidad y especies según el mundo (landscape.objects / objectDensity)
     */
    setWorld(worldConfig) {
        const landscape = worldConfig?.landscape || {};
        const objects = Array.isArray(landscape.objects) ? landscape.objects : [];
        const density = THREE.MathUtils.clamp(landscape.objectDensity ?? 0.5, 0, 1);
        const hasTrees = objects.some((name) => TREE_OBJECTS.includes(name));

        let conifers = 0;
        let rounds = 0;
        if (hasTrees) {
            if (objects.includes('pine_tree')) {
                conifers = 1;
            } else if (objects.includes('olive_tree') || objects.includes('palm')) {
                rounds = 0.85;
                conifers = 0.15;
            } else {
                rounds = 0.7;
                conifers = 0.3;
            }
        }

        const ground = new THREE.Color(landscape.groundColor || '#6f8a4c');
        const hsl = { h: 0, s: 0, l: 0 };
        ground.getHSL(hsl);
        const snowy = hsl.l > 0.85;
        const dark = hsl.l < 0.25;

        const conifer = [0x24492f, 0x2b5637, 0x31603c, 0x3a6a40].map((c) => new THREE.Color(c));
        const olive = objects.includes('olive_tree');
        const round = (olive ? [0x7d8a4a, 0x6b7a3e, 0x8f9552, 0x768444] : [0x6d8a3e, 0x7f9a44, 0x5f8446, 0x9aa246]).map((c) => new THREE.Color(c));
        if (landscape.coniferColors) conifer.splice(0, conifer.length, ...landscape.coniferColors.map((c) => new THREE.Color(c)));
        if (landscape.roundColors) round.splice(0, round.length, ...landscape.roundColors.map((c) => new THREE.Color(c)));
        if (snowy) conifer.forEach((c) => c.lerp(new THREE.Color(0xe8eef0), 0.3));

        this.flags = { conifers, rounds, bushes: hasTrees, density, rocks: landscape.rockDensity ?? 1 };
        this.palettes = { conifer, round, snowy, dark, ground, rock: landscape.rockHsl || null };
        this._reset();
    }

    _reset() {
        this.cache.clear();
        this.stale.clear();
        this.firstCell = null;
        this.lastCell = null;
        this.needsFill = true;
        this.needsFullWindow = true;
    }

    /** Celdas generadas actualmente (diagnóstico) */
    get cellCount() {
        return this.cache.size;
    }

    /**
     * Genera de forma determinista el contenido de una celda de 20 m de ruta
     * @returns {Array<Object>} placements { kind, x, y, z, scale, sy, yaw, tiltX, tiltZ, sink, hue }
     */
    computeCell(index) {
        const out = [];
        const start = index * CELL;
        if (!this.curve || !this.palettes || start < 0 || start > this.length) return out;

        const random = createRandom((this.seed ^ Math.imul(index + 7919, 2654435761)) >>> 0);
        const { conifers, rounds, bushes, density, rocks } = this.flags;
        const treeAttempts = conifers + rounds > 0 ? Math.ceil(density * 16) : 0;
        const bushAttempts = bushes ? Math.ceil(density * (this.detailed && this.palettes.snowy ? 1 : 5)) : 0;
        const rockAttempts = Math.round((2 + Math.round((1 - density) * 3)) * rocks);
        const terrain = this.terrain;

        // Punto lateral a la carretera; null si cae en una ladera o cerca de otro tramo de ruta
        const roadside = (minOffset, maxOffset, power, maxSlope) => {
            const along = random();
            const side = random() < 0.5 ? -1 : 1;
            const spread = random();
            const t = THREE.MathUtils.clamp((start + along * CELL) / this.length, 0, 1);
            this.curve.getPointAt(t, this.tmpPoint);
            this.curve.getTangentAt(t, this.tmpTangent);
            const norm = Math.hypot(this.tmpTangent.x, this.tmpTangent.z) || 1;
            const offset = minOffset + Math.pow(spread, power) * (maxOffset - minOffset);
            const x = this.tmpPoint.x - (this.tmpTangent.z / norm) * side * offset;
            const z = this.tmpPoint.z + (this.tmpTangent.x / norm) * side * offset;
            terrain.field(x, z);
            if (terrain.reserved || terrain.fieldDistance < offset * 0.7) return null;
            const y = terrain.fieldHeight;
            if (maxSlope < 1) {
                const gx = (terrain.heightAt(x + 2, z) - y) / 2;
                const gz = (terrain.heightAt(x, z + 2) - y) / 2;
                if (1 - 1 / Math.sqrt(1 + gx * gx + gz * gz) > maxSlope) return null;
            }
            return { x, y, z };
        };

        for (let i = 0; i < treeAttempts; i++) {
            const point = roadside(9, 75, 1.25, 0.2);
            if (!point) continue;
            const grove = smoothstep(0.34, 0.62, fbm(point.x * 0.02 + 5, point.z * 0.02 - 2, 3));
            // Detallado: masas de bosque con claros abiertos entre ellas.
            const openness = this.detailed ? smoothstep(0.36, 0.55, fbm(point.x * 0.0065 - 3, point.z * 0.0065 + 11, 2)) : 1;
            const accept = random();
            const pick = random();
            const scale = 0.85 + random() * 0.85;
            const yaw = random() * Math.PI * 2;
            const hue = random();
            const squash = 0.9 + random() * 0.3;
            if (accept > (0.15 + grove * 0.85) * (0.12 + openness * 0.88)) continue;
            const isConifer = pick * (conifers + rounds) < conifers;
            // Misma malla, siluetas distintas: pinos estrechos y altos o anchos y bajos, alguno algo torcido.
            const slim = this.detailed ? random() : 0;
            const width = this.detailed ? (isConifer ? 1.02 - slim * 0.42 : 0.88 + slim * 0.3) : 1;
            const stretch = this.detailed && isConifer ? 0.8 + slim * 0.65 : 1;
            const lean = this.detailed ? (random() - 0.5) * 0.09 : 0;
            out.push({
                kind: isConifer ? 'conifer' : 'round',
                ...point,
                scale: scale * width,
                sy: scale * squash * stretch,
                yaw,
                tiltX: lean,
                tiltZ: lean * 0.6,
                sink: -0.15,
                hue,
            });
        }

        for (let i = 0; i < bushAttempts; i++) {
            const point = roadside(7, 35, 1.4, 0.22);
            const scale = 0.5 + random() * 0.7;
            const yaw = random() * Math.PI * 2;
            const hue = random();
            if (!point) continue;
            out.push({ kind: 'bush', ...point, scale, sy: scale, yaw, tiltX: 0, tiltZ: 0, sink: -0.1, hue });
        }

        for (let i = 0; i < rockAttempts; i++) {
            const point = roadside(6.5, 60, 1.3, 0.3);
            const scale = 0.4 + Math.pow(random(), 2.2) * 1.9;
            const flat = 0.7 + random() * 0.5;
            const yaw = random() * Math.PI * 2;
            const tiltX = (random() - 0.5) * 0.4;
            const tiltZ = (random() - 0.5) * 0.4;
            const hue = random();
            if (!point) continue;
            out.push({ kind: 'rock', ...point, scale, sy: scale * flat, yaw, tiltX, tiltZ, sink: -scale * 0.25, hue });
        }

        // Matas que se comen el borde del arcén (en la nieve asoman pocas).
        const grassAttempts = this.detailed ? (this.palettes.snowy ? 40 : 250) : 0;
        for (let i = 0; i < grassAttempts; i++) {
            const point = roadside(4.5, 17, 1.9, 1);
            const scale = 0.28 + random() * 0.34;
            const yaw = random() * Math.PI * 2;
            const hue = random();
            // Agrupadas en manchas, no repartidas por igual.
            if (!point || fbm(point.x * 0.11, point.z * 0.11, 2) < 0.5) continue;
            out.push({ kind: 'grass', ...point, scale, sy: scale * (0.7 + random() * 0.5), yaw, tiltX: 0, tiltZ: 0, sink: -0.05, hue });
        }

        return out;
    }

    /**
     * Mantiene la ventana de decorado alrededor de la distancia del ciclista
     * @param {number} distance - Distancia recorrida sobre la ruta (m)
     */
    update(distance) {
        if (!this.curve || !this.palettes) return;

        const maxCell = Math.floor(this.length / CELL);
        const first = Math.max(0, Math.floor((distance - BEHIND) / CELL));
        const last = Math.min(maxCell, Math.floor((distance + AHEAD) / CELL));
        const center = Math.floor(distance / CELL);
        if (this.detailed && center !== this.centerCell) this.needsFill = true; // cambia qué queda cerca
        this.centerCell = center;

        if (first !== this.firstCell || last !== this.lastCell) {
            this.firstCell = first;
            this.lastCell = last;
            this.needsFill = true;
            // Libera las celdas que han quedado fuera de la ventana
            for (const key of this.cache.keys()) {
                if (key < first - 2 || key > last + 2) {
                    this.cache.delete(key);
                    this.stale.delete(key);
                }
            }
        }

        // Celdas pendientes: primero las más cercanas al ciclista
        let budget = this.needsFullWindow ? Infinity : CELLS_PER_FRAME;
        const missing = [];
        for (let k = first; k <= last; k++) {
            if (!this.cache.has(k) || this.stale.has(k)) missing.push(k);
        }
        missing.sort((a, b) => Math.abs(a - center) - Math.abs(b - center));
        for (const k of missing) {
            if (budget-- <= 0) break;
            this.cache.set(k, this.computeCell(k));
            this.stale.delete(k);
            this.needsFill = true;
        }
        if (this.needsFullWindow) this.needsFullWindow = false;

        if (this.needsFill) this._fill(first, last);
    }

    /** Reescribe las matrices y colores de los InstancedMesh con las celdas de la ventana */
    _fill(first, last) {
        const counts = Object.fromEntries(Object.keys(this.kinds).map((kind) => [kind, 0]));
        const { capacity } = this;
        const { dummy, color, palettes } = this;

        for (let k = first; k <= last; k++) {
            const placements = this.cache.get(k);
            if (!placements) continue;
            const ahead = (k - this.centerCell) * CELL;
            const near = this.detailed && ahead > -60 && ahead < NEAR_AHEAD;
            for (const p of placements) {
                if (p.kind === 'grass' && (ahead < -20 || ahead > GRASS_AHEAD)) continue;
                const wanted = near && (p.kind === 'conifer' || p.kind === 'round') ? `${p.kind}Near` : p.kind;
                const kind = counts[wanted] < capacity[wanted] ? wanted : p.kind;
                const slot = counts[kind];
                if (slot >= capacity[kind]) continue;
                counts[kind] = slot + 1;

                dummy.position.set(p.x, p.y + p.sink, p.z);
                dummy.rotation.set(p.tiltX, p.yaw, p.tiltZ);
                dummy.scale.set(p.scale, p.sy, p.scale);
                dummy.updateMatrix();

                for (const part of this.kinds[kind]) {
                    part.mesh.setMatrixAt(slot, dummy.matrix);
                    if (part.colored) part.mesh.setColorAt(slot, this._colorFor(p, color, palettes));
                }
            }
        }

        for (const [kind, parts] of Object.entries(this.kinds)) {
            for (const part of parts) {
                part.mesh.count = counts[kind];
                part.mesh.instanceMatrix.needsUpdate = true;
                if (part.mesh.instanceColor) part.mesh.instanceColor.needsUpdate = true;
            }
        }
        this.needsFill = false;
    }

    _colorFor(p, color, palettes) {
        switch (p.kind) {
            case 'conifer': {
                const base = palettes.conifer[Math.floor(p.hue * palettes.conifer.length) % palettes.conifer.length];
                return color.copy(base).offsetHSL((p.hue - 0.5) * 0.02, 0, (p.hue - 0.5) * 0.05);
            }
            case 'round': {
                const base = palettes.round[Math.floor(p.hue * palettes.round.length) % palettes.round.length];
                return color.copy(base).offsetHSL((p.hue - 0.5) * 0.03, 0, (p.hue - 0.5) * 0.06);
            }
            case 'grass':
                return color.copy(palettes.ground).offsetHSL((p.hue - 0.5) * 0.04, 0.04, (p.hue - 0.45) * 0.12);
            case 'bush': {
                const base = palettes.round[Math.floor(p.hue * palettes.round.length) % palettes.round.length];
                // Detallado: matorral del color del suelo; con el de las copas, en otoño parecían calabazas.
                if (this.detailed) return color.copy(palettes.ground).lerp(palettes.conifer[0], 0.35 + p.hue * 0.3).multiplyScalar(0.95);
                return color.copy(base).offsetHSL(0, -0.03, -0.04);
            }
            default: {
                if (palettes.rock) {
                    const [h, s, l] = palettes.rock;
                    return color.setHSL(h + (p.hue - 0.5) * 0.04, s, l + (p.hue - 0.5) * 0.18);
                }
                if (palettes.dark) return color.setHSL(0.02 + p.hue * 0.04, 0.12, 0.1 + p.hue * 0.1);
                if (palettes.snowy) return color.setHSL(0.6, 0.05, 0.5 + p.hue * 0.25);
                return color.setHSL(0.09 + p.hue * 0.06, 0.06, 0.42 + p.hue * 0.2);
            }
        }
    }

    dispose() {
        this.group.removeFromParent();
        for (const parts of Object.values(this.kinds)) {
            for (const part of parts) part.mesh.dispose();
        }
        new Set(this.disposables).forEach((resource) => resource.dispose());
        this.cache.clear();
        this.stale.clear();
        this.curve = null;
    }
}
