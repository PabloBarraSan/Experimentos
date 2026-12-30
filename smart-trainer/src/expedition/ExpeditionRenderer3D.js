import { createLife } from './scene/life.js';
import * as THREE from 'three';
import { seeded, smoothstep, valueNoise } from './scene/noise.js';
import { createSky } from './scene/sky.js';
import { createProfileRibbon, createAsphaltTextures, createGravelTexture, ASPHALT_WIDTH } from './scene/road.js';
import { createStartGate, placeOnRoute, createSummitBeacon, createFence, createCabin, createRoadPosts } from './scene/props.js';
import { createPostProcessing } from './scene/post.js';
import { createPrecipitation } from './scene/weather.js';
import { drawnGap } from '../game/RivalService.js';
import { createCyclist, animateCyclist, updateRiderStance, visualCadence, RIDER_POSITIONS, DEFAULT_RIDER_POSITION, BIKE } from './Cyclist.js';
import { placeOnRoad, createPlacement, ROAD_LIFT, ROAD_CROWN } from './roadPlacement.js';
import { stepSpeed } from '../ride/RidePhysics.js';
import { getRiderPrefs } from '../storage/settings.js';
import { buildRouteCurve } from '../ride/RouteCurve.js';
import { RideTerrain } from '../ride/scenery/RideTerrain.js';
import { RideDecor } from '../ride/scenery/RideDecor.js';
import { expandBlocks, BLOCK_TYPES } from '../workouts/model.js';
import { LANDSCAPES, hashString, workoutSeries } from './landscapes.js';
import { gateDistance, nextGate } from './seriesGate.js';
import { planWorkoutTerrain, extendPlan, elevationAt, gradeAt, distanceAtTime, headingAt } from './workoutTerrain.js';

const BIKE_MASS = 8; // kg
const RIVAL_MASS = 76; // kg (ciclista + bici)

// La ruta es abierta y sale del entrenamiento (ver workoutTerrain.js): la carretera se construye por tramos de
// ruta que entran y salen de una ventana alrededor del ciclista; terreno y decorado son los del modo ruta.
const CHUNK_LENGTH = 250;      // m de curva por tramo de carretera
const CHUNKS_BEHIND = 1;
const CHUNKS_AHEAD = 3;
const TERRAIN_BUDGET_MS = 3;   // ms por frame para recalcular el terreno que sigue al ciclista
const DRIFT_TOLERANCE = 15;    // m de desfase con el plan a partir de los que se replanifica al cambiar de bloque
const REPLAN_MARGIN = 12;      // m por delante del ciclista que no cambian al replanificar (la rueda delantera)
const TAIL_MARGIN = 400;       // m antes del final de la ruta en los que se alarga con llano
const TAIL_EXTENSION = 1500;   // m que se añaden cada vez
// Plan por defecto si la expedición no trae entrenamiento: rodaje de 30 min.
const DEFAULT_BLOCKS = [{ type: BLOCK_TYPES.STEADY, duration: 1800, targetType: 'power_ftp', targetValue: 65, targetValueEnd: null, repeat: 1 }];

const CAMERA_PRESETS = {
    close: { distance: 5.9, height: 2.6, lookHeight: 1.15, lookAhead: 5.2, fov: 46 },
    standard: { distance: 8.0, height: 3.1, lookHeight: 1.05, lookAhead: 7.2, fov: 47 },
    wide: { distance: 13.2, height: 5.1, lookHeight: 0.9, lookAhead: 12, fov: 51 },
};

const QUALITY_PRESETS = {
    low: { pixelRatio: 1, shadows: false, shadowMap: 0, shadowExtent: 0, post: false, particles: 40, rivals: 2, precipitation: 600 },
    // Sombras solo cerca del ciclista (sin árboles ni hierba) y sin postproceso: ~3x más fluido en GPUs integradas.
    medium: { pixelRatio: 1, shadows: true, shadowMap: 1536, shadowExtent: 24, post: false, particles: 80, rivals: 4, precipitation: 1400 },
    high: { pixelRatio: 1.25, shadows: true, shadowMap: 2048, shadowExtent: 28, post: true, particles: 140, rivals: 5, precipitation: 2600 },
};

// Cada bloque de entrenamiento tiñe la atmósfera sobre los colores del paisaje (`tint`: cuánto).
const BLOCK_PALETTES = {
    warmup: { accent: 0xffbf69, fog: 0xf0dcc0, sky: 0x6ba0d6, sun: 0xffe2b8, tint: 0.35 },
    cooldown: { accent: 0x89d8ff, fog: 0xf3c9ae, sky: 0x5a78b4, sun: 0xffc090, tint: 0.6 },
    rest: { accent: 0x72e6c1, fog: 0xcfe8e2, sky: 0x55a8d4, sun: 0xfff0d6, tint: 0.35 },
    interval: { accent: 0xff6b45, fog: 0xf2cfa4, sky: 0x4f7cc0, sun: 0xffd092, tint: 0.45 },
    ramp: { accent: 0xff9c4a, fog: 0xecd2b0, sky: 0x5a8ac6, sun: 0xffdca8, tint: 0.35 },
    steady: { accent: 0x63e0b5, fog: 0xc4d9e6, sky: 0x4a8fd6, sun: 0xfff0d4, tint: 0.2 },
};

// Pelotón: la fuerza es la fracción de la potencia objetivo que empujan. Los ritmos
// son parecidos a propósito para que tu esfuerzo real decida si los pasas o te pasan.
const RIVALS = [
    { name: 'Marta', color: 0xff5c93, strength: 0.99, lane: -1.8, phase: 0.1, attacker: false, startGap: 14 },
    { name: 'Iker', color: 0xf1f1ec, strength: 1.0, lane: 1.7, phase: 0.45, attacker: true, startGap: 6 },
    { name: 'Lucía', color: 0x9b6bff, strength: 0.96, lane: -1.0, phase: 0.7, attacker: false, startGap: -9 },
    { name: 'Diego', color: 0x3a63e0, strength: 1.02, lane: 1.0, phase: 0.2, attacker: true, startGap: -17 },
    { name: 'Carla', color: 0xc2283a, strength: 0.975, lane: -2.4, phase: 0.85, attacker: false, startGap: 27 },
];

// Clima por mundo: la lluvia de Bruma empeora con el esfuerzo; la nieve del Norte
// llega al ganar altura (progreso de la ruta).
const WEATHER = {
    mist: { kind: 'rain', byBlock: { interval: 0.95, ramp: 0.8, steady: 0.6, warmup: 0.35, rest: 0.3, cooldown: 0.4 } },
    north: { kind: 'snow', fromProgress: 0.3, toProgress: 0.75, max: 0.95 },
};

// El ciclista se modela en metros reales y se amplía para leerse bien desde la cámara.
const RIDER_SCALE = 1.4;
const MOTE_OPACITY = 0.3;
// Rivales: a partir de estos metros de cámara se ocultan las piezas pequeñas (radios, cambio, gafas).
const RIVAL_DETAIL_DISTANCE = 15;
// Los que pasan pegados a la cámara se abren hasta el borde del asfalto: por dentro taparían media pantalla.
const RIVAL_WIDE_LANE = 2.65;
const DUEL_LANE = 1.25; // m: el rival de la serie rueda al lado, sin meterse dentro de ti
// Con el pórtico así de cerca (m) los carteles se esconden: se cruzarían con su pancarta.
const LABEL_GATE_DISTANCE = 60;
const SMALL_PART_RADIUS = 0.13; // m, sin la escala del ciclista
const ROAD_SURFACE_Y = ROAD_LIFT + ROAD_CROWN;
const _placement = createPlacement();
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const FORWARD_AXIS = new THREE.Vector3(0, 0, 1);

export function createExpeditionRenderer3D(canvas, options = {}) {
    return new ExpeditionRenderer3D(canvas, options);
}

class ExpeditionRenderer3D {
    constructor(canvas, {
        cameraMode = 'standard',
        quality = 'medium',
        reducedMotion = false,
        mission = null,
        onQualityAdapt = null,
        riderWeight = 70,
        workout = null,
        ftp = 200,
    } = {}) {
        this.canvas = canvas;
        // Física de la velocidad: masa total y CdA de la posición elegida para el ciclista.
        this.riderMass = riderWeight + BIKE_MASS;
        this.riderCda = (RIDER_POSITIONS[getRiderPrefs().position] || RIDER_POSITIONS[DEFAULT_RIDER_POSITION]).cda;
        // Ruta del entrenamiento: subidas en las series, bajadas en las recuperaciones y llano en el calentamiento.
        this.ftp = Number(ftp) || 200;
        this.powerScale = 1;
        const blocks = expandBlocks(workout?.blocks || []);
        this.workoutBlocks = blocks.length ? blocks : DEFAULT_BLOCKS;
        this.routeSeed = hashString(`${mission?.id || workout?.id || ''}|${mission?.world || 'aurora'}|${workout?.id || ''}`);
        this.plan = this.planRoute();
        this.playerSpeed = 0;
        this.sessionElapsed = 0;
        this.cruiseSpeed = 8;
        this.onQualityAdapt = onQualityAdapt;
        this.frameAverageMs = 16.7;
        this.perfElapsedMs = 0;
        this.slowMs = 0;
        this.pixelRatioScale = 1;
        this.cameraMode = CAMERA_PRESETS[cameraMode] ? cameraMode : 'standard';
        this.quality = resolveQuality(quality);
        this.reducedMotion = reducedMotion;
        this.mission = mission || { world: 'aurora' };
        this.worldStyle = LANDSCAPES[this.mission.world] || LANDSCAPES.aurora;
        this.sunDirection = new THREE.Vector3(...this.worldStyle.sun.direction).normalize();
        this.state = {
            flow: 0,
            power: 0,
            cadence: 0,
            speed: 0,
            targetPower: 0,
            blockType: 'steady',
            duelPower: null, // vatios del rival (tú, otro día) mientras dura una serie; null = no hay duelo
            duelSeries: null, // índice del bloque del duelo
            progress: 0,
            paused: true,
            raceEnabled: true,
        };
        this.wetness = 0;
        this.referencePower = 0;
        this.duel = null;
        this.duelRoom = 0;
        this.raceStatus = { rank: 1, total: 1, entries: [] };
        this.visualDistance = 0;
        this.cameraLookTarget = new THREE.Vector3(0, 1, 0);
        this.cameraBank = 0;
        this.cameraFov = CAMERA_PRESETS[this.cameraMode].fov;
        this.lastTimestamp = performance.now();
        this.frameId = null;
        this.elapsed = 0;
        this.atmosphereTarget = {
            sky: new THREE.Color(),
            fog: new THREE.Color(),
            sun: new THREE.Color(),
            accent: new THREE.Color(),
        };

        this.setupRenderer();
        this.setupScene();
        this.buildWorld();
        this.player = createCyclist({ accent: 0x63e0b5, ghost: false });
        this.ghost = createCyclist({ accent: 0x8ed9ff, ghost: true });
        this.player.group.scale.setScalar(RIDER_SCALE);
        this.ghost.group.scale.setScalar(RIDER_SCALE * 0.96);
        this.ghost.group.visible = false;
        this.scene.add(this.player.group, this.ghost.group);
        this.buildFlowParticles();
        this.buildRivals();
        this.buildWeather();
        this.setupPostProcessing();
        this.resize();

        this._boundResize = () => this.resize();
        window.addEventListener('resize', this._boundResize);
        this.frameId = requestAnimationFrame((timestamp) => this.draw(timestamp));
    }

    setupRenderer() {
        const quality = QUALITY_PRESETS[this.quality];
        this.renderer = new THREE.WebGLRenderer({
            canvas: this.canvas,
            antialias: this.quality !== 'low' && !quality.post,
            powerPreference: 'high-performance',
            alpha: false,
        });
        this.renderer.outputColorSpace = THREE.SRGBColorSpace;
        this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
        this.renderer.toneMappingExposure = 1;
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, quality.pixelRatio));
        this.renderer.shadowMap.enabled = quality.shadows;
        this.renderer.shadowMap.type = THREE.PCFShadowMap;
    }

    setupScene() {
        const style = this.worldStyle;
        this.scene = new THREE.Scene();
        // Colores compartidos entre cielo, niebla y agua: una sola transición los mueve a todos.
        this.zenithColor = new THREE.Color(style.sky);
        this.horizonColor = new THREE.Color(style.fog);
        this.scene.background = this.horizonColor;
        this.scene.fog = new THREE.FogExp2(0xffffff, style.fogDensity);
        this.scene.fog.color = this.horizonColor;

        this.skyDome = createSky({
            zenith: this.zenithColor,
            horizon: this.horizonColor,
            sunDirection: this.sunDirection,
            ridge: { ...style.ridge, seed: this.routeSeed },
        });
        this.skyDome.material.uniforms.cloudCover.value = style.clouds;
        this.scene.add(this.skyDome);

        this.camera = new THREE.PerspectiveCamera(48, 1, 0.1, 1200);
        this.camera.position.set(0, 5, -10);

        this.hemiLight = new THREE.HemisphereLight(0xbcd6ee, 0x3d4a33, style.hemi);
        this.scene.add(this.hemiLight);

        this.sunLight = new THREE.DirectionalLight(style.sun.color, style.sun.intensity);
        this.sunLight.target = new THREE.Object3D();
        this.scene.add(this.sunLight, this.sunLight.target);
        this.configureShadows();

        const right = new THREE.Vector3().crossVectors(Y_AXIS, this.sunDirection).normalize();
        this.lightBasis = { right, up: new THREE.Vector3().crossVectors(this.sunDirection, right).normalize() };
    }

    configureShadows() {
        const preset = QUALITY_PRESETS[this.quality];
        this.sunLight.castShadow = preset.shadows;
        if (!preset.shadows) return;
        const { shadow } = this.sunLight;
        shadow.mapSize.set(preset.shadowMap, preset.shadowMap);
        const extent = preset.shadowExtent;
        Object.assign(shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, near: 1, far: 420 });
        shadow.camera.updateProjectionMatrix();
        shadow.bias = -0.0004;
        shadow.normalBias = 0.05;
        shadow.map?.dispose();
        shadow.map = null;
    }

    setupPostProcessing() {
        this.post?.dispose();
        this.post = null;
        if (!QUALITY_PRESETS[this.quality].post) return;
        const width = Math.max(1, this.canvas.clientWidth);
        const height = Math.max(1, this.canvas.clientHeight);
        this.post = createPostProcessing({
            renderer: this.renderer,
            scene: this.scene,
            camera: this.camera,
            quality: this.quality,
            width,
            height,
        });
    }

    buildWorld() {
        this.world = new THREE.Group();
        this.scene.add(this.world);
        this.worldDisposers = [];

        // Terreno y decorado del modo ruta: siguen al ciclista por tramos y se apoyan en la ruta del plan.
        this.terrain = new RideTerrain(this.world);
        this.terrain.setStyle({ ground: this.worldStyle.ground, shoulder: this.worldStyle.shoulder, reliefScale: this.worldStyle.relief, sideRelief: this.worldStyle.sideRelief, detail: true });
        this.decor = new RideDecor(this.world, this.terrain, { detailed: true });
        this.decor.setWorld({
            landscape: {
                objects: this.worldStyle.trees,
                objectDensity: this.worldStyle.treeDensity,
                groundColor: this.worldStyle.ground,
                // El sombreado de vértice de la copa se come media luz: los tonos de landscapes.js son los que se ven.
                roundColors: this.worldStyle.round.map((color) => new THREE.Color(color).multiplyScalar(1.35)),
                coniferColors: this.worldStyle.conifer.map((color) => new THREE.Color(color).multiplyScalar(2)),
                rockHsl: this.worldStyle.rock,
                rockDensity: this.worldStyle.rocks,
            },
        });
        this.worldDisposers.push(() => {
            this.decor.dispose();
            this.terrain.dispose();
        });

        this.buildRoadMaterials();
        this.roadChunks = new Map();
        this.worldDisposers.push(() => this.disposeRoadChunks());

        // Una sola baliza que se construye en el origen y espera en la cima de la próxima subida (updateBeacon).
        this.beacon = createSummitBeacon({
            curve: new THREE.LineCurve3(new THREE.Vector3(), new THREE.Vector3(0, 0, 1)),
            terrain: { heightAt: () => 0 },
            t: 0,
            lateral: 0,
            accentHex: 0xffa64d,
        });
        this.world.add(this.beacon.object);
        this.worldDisposers.push(() => this.beacon.dispose());
        this.life = createLife(this);
        this.worldDisposers.push(() => this.life.dispose());
        this.startProps = [];
        this.worldDisposers.push(() => this.disposeStartProps());
        this.seriesGate = null;
        this.worldDisposers.push(() => this.disposeSeriesGate());

        this.applyRoute();
    }

    /** Plan de altimetría desde cero para los bloques actuales (física del jugador con un Flow medio). */
    planRoute(from = null) {
        return planWorkoutTerrain({
            blocks: this.workoutBlocks,
            ftp: this.ftp,
            powerScale: this.powerScale,
            mass: this.riderMass,
            cda: this.riderCda * 0.94,
            from,
        });
    }

    /**
     * Construye la curva de la ruta a partir del plan y se la pasa al terreno, al decorado y a la carretera.
     * @param {number|null} changedFrom - Distancia desde la que la ruta ha cambiado (replanificación en directo): lo
     *   anterior sigue igual y el escenario se actualiza sin reconstruirse de golpe. null: ruta nueva.
     */
    applyRoute(changedFrom = null) {
        const { plan } = this;
        const points = plan.elevations.map((elevation, index) => {
            const distance = index * plan.step;
            return {
                distance,
                elevation,
                grade: gradeAt(plan, distance),
                heading: headingAt(distance, this.routeSeed),
            };
        });
        this.route = buildRouteCurve(points, plan.length);
        this.routeCurve = this.route.curve;
        this.routeLength = plan.length;
        this.mapOutline = null;
        this.profileSamples = null;
        this.beaconTarget = undefined;
        this.series = workoutSeries(plan.blocks, this.ftp, this.powerScale);

        const incremental = changedFrom !== null;
        this.life.reset();
        this.terrain.setRoute(this.route.threePoints, { incremental });
        if (incremental) {
            this.decor.updateCurve({ curve: this.routeCurve, length: this.route.curveLength }, this.route.distanceToMeters(changedFrom));
        } else {
            this.decor.setRoute({ curve: this.routeCurve, length: this.route.curveLength, seed: this.routeSeed });
            this.snapCamera = true;
        }
        this.disposeRoadChunks();
        this.roadChunksNeedFull = true;
        // Pórtico, valla y cabaña están en los primeros metros: solo se recolocan si la ruta cambia ahí.
        if (!incremental || changedFrom < 320) this.buildStartProps();
    }

    buildStartProps() {
        this.disposeStartProps();
        const curve = this.routeCurve;
        const at = (distance) => this.route.distanceToU(distance);
        const add = (prop) => {
            this.world.add(prop.object);
            this.startProps.push(prop);
        };
        add(createStartGate({ curve, t: at(14), title: this.mission.title || 'Expedición', accentHex: 0x63e0b5 }));
        add(createFence({ curve, terrain: this.terrain, tStart: at(40), tEnd: at(125), lateral: -10.2, quality: this.quality }));
        add(createCabin({ curve, terrain: this.terrain, t: at(230), lateral: 26 }));
    }

    disposeStartProps() {
        this.startProps?.forEach((prop) => {
            prop.object.removeFromParent();
            prop.dispose();
        });
        this.startProps = [];
    }

    buildRoadMaterials() {
        const asphalt = createAsphaltTextures();
        const gravel = createGravelTexture();
        this.roadMaterial = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            map: asphalt.map,
            bumpMap: asphalt.bumpMap,
            bumpScale: 1.4,
            roughness: 0.9,
            metalness: 0,
        });
        // El talud baja del borde del asfalto hasta el suelo del corredor.
        this.shoulderMaterial = new THREE.MeshStandardMaterial({
            color: 0xffffff,
            vertexColors: true,
            map: gravel,
            roughness: 1,
        });
        gravel.repeat.set(1, 1);
        // Del gris de la grava, junto al asfalto, al color del suelo en el borde (la textura oscurece: se compensa).
        const textureMean = new THREE.Color(0x7c735f);
        const seenAs = (color, level) => {
            const wanted = new THREE.Color(color).multiplyScalar(level);
            return new THREE.Color(wanted.r / textureMean.r, wanted.g / textureMean.g, wanted.b / textureMean.b);
        };
        const stone = seenAs(this.worldStyle.shoulder, 0.5);
        const ground = seenAs(this.worldStyle.ground, 0.55);
        const blend = stone.clone().lerp(ground, 0.75);
        this.shoulderColors = [ground, blend, stone, stone, blend, ground].map((color) => color.toArray());
        this.worldDisposers.push(() => {
            asphalt.map.dispose();
            asphalt.bumpMap.dispose();
            gravel.dispose();
            this.roadMaterial.dispose();
            this.shoulderMaterial.dispose();
        });
    }

    /** Tramo `index` de la carretera (talud, asfalto e hitos), en metros de arco de la curva. */
    buildRoadChunk(index) {
        const length = this.route.curveLength;
        const t0 = (index * CHUNK_LENGTH) / length;
        const t1 = Math.min(1, ((index + 1) * CHUNK_LENGTH) / length);
        if (!(t1 > t0)) return null;
        const tRange = [t0, t1];
        const half = ASPHALT_WIDTH / 2;
        const bridges = this.life.sites.filter(site=>site.river).map(site=>this.route.distanceToU(site.d));
        const omit = t => bridges.some(center=>Math.abs(center-t)*length < 18);
        const shoulder = createProfileRibbon(this.routeCurve, {
            profile: [[-6, -0.835], [-4.6, -0.5], [-half - 0.15, -0.09], [half + 0.15, -0.09], [4.6, -0.5], [6, -0.835]],
            material: this.shoulderMaterial, omit,
            tileMeters: 4,
            uSpan: 3.8,
            tRange,
            segmentLength: 2,
            columnColors: this.shoulderColors,
            // El borde de la grava entra y sale del suelo en vez de cortar en línea recta.
            heightJitter: (column, meters) => (column === 1 || column === 4 ? (valueNoise(meters * 0.16, column * 9) - 0.5) * 0.5 : 0),
        });
        const road = createProfileRibbon(this.routeCurve, {
            // Ligero bombeo central para que la luz revele el relieve.
            profile: [[-half, 0], [0, ROAD_CROWN], [half, 0]],
            material: this.roadMaterial,
            tileMeters: ASPHALT_WIDTH,
            lift: ROAD_LIFT,
            tRange,
            segmentLength: 1.4,
        });
        const posts = createRoadPosts({ curve: this.routeCurve, tRange, omit });
        this.world.add(shoulder, road, posts.object);
        return { meshes: [shoulder, road], posts };
    }

    disposeRoadChunks() {
        for (const chunk of this.roadChunks?.values() || []) {
            chunk.meshes.forEach((mesh) => {
                mesh.removeFromParent();
                mesh.geometry.dispose();
            });
            chunk.posts.object.removeFromParent();
            chunk.posts.dispose();
        }
        this.roadChunks?.clear();
    }

    /** Mantiene la ventana de tramos alrededor del ciclista: uno nuevo por frame, o todos con `full`. */
    updateRoadChunks(curveMeters, full) {
        const lastChunk = Math.max(0, Math.ceil(this.route.curveLength / CHUNK_LENGTH) - 1);
        const current = Math.min(lastChunk, Math.max(0, Math.floor(curveMeters / CHUNK_LENGTH)));
        const from = Math.max(0, current - CHUNKS_BEHIND);
        const to = Math.min(lastChunk, current + CHUNKS_AHEAD);
        for (const [index, chunk] of this.roadChunks) {
            if (index >= from && index <= to) continue;
            chunk.meshes.forEach((mesh) => {
                mesh.removeFromParent();
                mesh.geometry.dispose();
            });
            chunk.posts.object.removeFromParent();
            chunk.posts.dispose();
            this.roadChunks.delete(index);
        }
        let budget = full ? Infinity : 1;
        // Primero el tramo del ciclista y luego hacia delante.
        for (let index = current; index <= to && budget > 0; index += 1) {
            if (this.roadChunks.has(index)) continue;
            const chunk = this.buildRoadChunk(index);
            if (chunk) this.roadChunks.set(index, chunk);
            budget -= 1;
        }
        for (let index = current - 1; index >= from && budget > 0; index -= 1) {
            if (this.roadChunks.has(index)) continue;
            const chunk = this.buildRoadChunk(index);
            if (chunk) this.roadChunks.set(index, chunk);
            budget -= 1;
        }
    }

    /** Escenario alrededor del ciclista: carretera, terreno, decorado, baliza de la próxima cima y final de la ruta. */
    updateScenery(position) {
        if (this.visualDistance > this.plan.length - TAIL_MARGIN) {
            // Se va por delante del plan (o la sesión sigue): la ruta se alarga con llano.
            const previousLength = this.plan.length;
            this.plan = extendPlan(this.plan, TAIL_EXTENSION);
            this.applyRoute(previousLength - REPLAN_MARGIN);
        }
        const curveMeters = this.route.distanceToMeters(this.visualDistance);
        this.updateRoadChunks(curveMeters, this.roadChunksNeedFull);
        this.roadChunksNeedFull = false;
        this.terrain.update(position.x, position.z, TERRAIN_BUDGET_MS);
        this.decor.update(curveMeters);
        this.updateBeacon();
    }

    /** Pórtico de la próxima serie («Serie 2/3 · 180 W · 10 min») o de la meta: se cruza justo cuando empieza. */
    updateSeriesGate(delta) {
        const active = !this.state.paused;
        if (active) {
            this.sessionElapsed += delta; // entre avisos del reloj de la sesión (update({ elapsed }))
            this.cruiseSpeed += (this.playerSpeed - this.cruiseSpeed) * (1 - Math.exp(-delta / 6));
        }
        let gate = this.seriesGate;
        // Ya cruzado: se queda donde está hasta que sale de cámara.
        if (gate && gate.start <= this.sessionElapsed) {
            if (this.visualDistance < gate.distance + 25) return;
            this.disposeSeriesGate();
            gate = null;
        }
        const next = nextGate(this.series, this.plan.duration, this.sessionElapsed, Boolean(gate));
        const key = next ? `${next.title}|${next.subtitle}` : null;
        if ((gate?.key ?? null) !== key) {
            this.disposeSeriesGate();
            gate = null;
            if (!next) return;
        }
        if (!next) return;
        const wanted = gateDistance({
            distance: this.visualDistance,
            speed: Math.max(3, this.cruiseSpeed),
            remaining: next.start - this.sessionElapsed,
            planned: Math.max(this.visualDistance + 60, distanceAtTime(this.plan, next.start)),
        });
        if (!gate) {
            const built = createStartGate({
                curve: this.routeCurve,
                t: this.route.distanceToU(wanted),
                title: next.title,
                subtitle: next.subtitle,
                accentHex: next.finish ? 0x63e0b5 : 0xff8a4c,
                large: true,
            });
            this.world.add(built.object);
            this.seriesGate = { ...built, key, distance: wanted };
            gate = this.seriesGate;
        } else if (active) {
            gate.distance += (wanted - gate.distance) * (1 - Math.exp(-delta * 2.5));
        }
        gate.start = next.start;
        gate.object.visible = gate.distance - this.visualDistance < 600;
        if (gate.object.visible) placeOnRoute(gate.object, this.routeCurve, this.route.distanceToU(gate.distance));
    }

    disposeSeriesGate() {
        this.seriesGate?.object.removeFromParent();
        this.seriesGate?.dispose();
        this.seriesGate = null;
    }

    /** La baliza espera en la cima de la próxima subida (oculta si ya no quedan). */
    updateBeacon() {
        const climb = this.plan.climbs.find((candidate) => candidate.top > this.visualDistance - 40) || null;
        const target = climb ? climb.top : null;
        if (target === this.beaconTarget) return;
        this.beaconTarget = target;
        this.beacon.object.visible = target !== null;
        if (target === null) return;
        const point = this.routeCurve.getPointAt(this.route.distanceToU(target));
        const tangent = this.routeCurve.getTangentAt(this.route.distanceToU(target));
        const norm = Math.hypot(tangent.x, tangent.z) || 1;
        const x = point.x - (tangent.z / norm) * 9;
        const z = point.z + (tangent.x / norm) * 9;
        this.beacon.object.position.set(x, this.terrain.heightAt(x, z), z);
    }

    /** Punto y tangente de la carretera a una distancia de ruta (puede ser negativa o pasar de la meta). */
    roadFrame(distance, point = new THREE.Vector3(), tangent = new THREE.Vector3()) {
        const u = this.route.distanceToU(distance);
        this.routeCurve.getPointAt(u, point);
        this.routeCurve.getTangentAt(u, tangent).normalize();
        return { point, tangent };
    }

    /**
     * Ruta del entrenamiento al empezar (o reanudar): plan desde el principio con los bloques reales e intensidad,
     * y el ciclista colocado donde el plan prevé estar en `elapsed` (el pelotón le acompaña).
     */
    setWorkout({ blocks, ftp = this.ftp, powerScale = this.powerScale, elapsed = 0 } = {}) {
        if (blocks?.length) this.workoutBlocks = blocks;
        this.ftp = Number(ftp) || this.ftp;
        this.powerScale = powerScale;
        this.plan = this.planRoute();
        const previous = this.visualDistance;
        this.visualDistance = distanceAtTime(this.plan, elapsed);
        this.sessionElapsed = elapsed;
        this.disposeSeriesGate();
        this.rivals?.forEach((rival) => { rival.distance += this.visualDistance - previous; });
        this.applyRoute();
    }

    /**
     * Mantiene la ruta sincronizada con el entrenamiento en directo. Con `force` (bloque alargado, intensidad) se
     * replanifica siempre; si no (cambio de bloque, también al saltar uno), solo si el ciclista se ha desfasado del
     * plan. Lo ya recorrido y los metros justo delante no cambian.
     * @returns {boolean} true si la ruta ha cambiado
     */
    syncWorkout({ blocks = this.workoutBlocks, powerScale = this.powerScale, elapsed = 0, force = false } = {}) {
        this.workoutBlocks = blocks?.length ? blocks : this.workoutBlocks;
        this.sessionElapsed = elapsed;
        this.powerScale = powerScale;
        if (!force && Math.abs(distanceAtTime(this.plan, elapsed) - this.visualDistance) < DRIFT_TOLERANCE) return false;
        const speed = Math.max(1, this.playerSpeed || 0);
        this.plan = this.planRoute({
            plan: this.plan,
            distance: this.visualDistance + REPLAN_MARGIN,
            time: elapsed + REPLAN_MARGIN / speed,
            speed: this.playerSpeed || 0,
        });
        this.applyRoute(this.visualDistance + REPLAN_MARGIN);
        return true;
    }

    disposeWorld() {
        this.worldDisposers?.forEach((dispose) => dispose());
        this.world?.removeFromParent();
    }

    buildFlowParticles() {
        const count = QUALITY_PRESETS[this.quality].particles;
        const positions = new Float32Array(count * 3);
        for (let index = 0; index < count; index += 1) {
            positions[index * 3] = (seeded(index + 800) - 0.5) * 12;
            positions[index * 3 + 1] = seeded(index + 900) * 6;
            positions[index * 3 + 2] = (seeded(index + 1000) - 0.5) * 24;
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        this.particleMaterial = new THREE.PointsMaterial({
            color: 0x63e0b5,
            size: 0.12,
            map: getSoftDotTexture(),
            transparent: true,
            opacity: 0,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
        });
        this.flowParticles = new THREE.Points(geometry, this.particleMaterial);
        this.flowParticles.frustumCulled = false;
        this.scene.add(this.flowParticles);

        // Polvo en suspensión iluminado por el sol: da profundidad y sensación de aire.
        const motes = QUALITY_PRESETS[this.quality].particles * 3;
        const motePositions = new Float32Array(motes * 3);
        for (let index = 0; index < motes; index += 1) {
            motePositions[index * 3] = (seeded(index + 2100) - 0.5) * 60;
            motePositions[index * 3 + 1] = seeded(index + 2300) * 14;
            motePositions[index * 3 + 2] = (seeded(index + 2500) - 0.5) * 60;
        }
        const moteGeometry = new THREE.BufferGeometry();
        moteGeometry.setAttribute('position', new THREE.BufferAttribute(motePositions, 3));
        this.moteMaterial = new THREE.PointsMaterial({
            color: 0xfff1d6,
            size: 0.05,
            map: getSoftDotTexture(),
            transparent: true,
            opacity: this.reducedMotion ? 0 : MOTE_OPACITY,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
        });
        this.dustMotes = new THREE.Points(moteGeometry, this.moteMaterial);
        this.dustMotes.frustumCulled = false;
        this.scene.add(this.dustMotes);
    }

    disposeParticles() {
        [this.flowParticles, this.dustMotes].forEach((points) => {
            this.scene.remove(points);
            points.geometry.dispose();
        });
        this.particleMaterial.dispose();
        this.moteMaterial.dispose();
    }

    buildRivals() {
        const count = QUALITY_PRESETS[this.quality].rivals;
        this.rivals = RIVALS.slice(0, count).map((config) => {
            const cyclist = createCyclist({ accent: config.color, ghost: false });
            cyclist.group.scale.setScalar(RIDER_SCALE);
            const label = createNameLabel(config.name, config.color);
            label.sprite.position.set(0, 2.0, 0);
            cyclist.group.add(label.sprite);
            this.scene.add(cyclist.group);
            const smallParts = findSmallParts(cyclist.group);
            smallParts.forEach((mesh) => { mesh.castShadow = false; }); // su sombra no se distingue
            return {
                smallParts,
                detailed: true,
                config,
                cyclist,
                label,
                distance: this.visualDistance + config.startGap,
                gap: config.startGap,
                crank: Math.random() * Math.PI * 2,
                labelText: '',
                labelClock: 0,
            };
        });
    }

    disposeRivals() {
        this.rivals?.forEach(({ cyclist, label }) => {
            label.dispose();
            cyclist.group.traverse((child) => {
                if (!child.isMesh || child.geometry.userData.shared) return;
                child.geometry.dispose();
            });
            cyclist.group.removeFromParent();
        });
        this.rivals = [];
    }

    // Cada rival avanza como avanzaría el jugador con su potencia: v = k·P. Así, con la
    // misma potencia que ellos os mantenéis juntos, y empujar más o menos os separa.
    /** Apoya el ciclista en la carretera (ver roadPlacement.js) y suaviza su inclinación en curva. */
    placeCyclist(cyclist, distance, lane, speed, delta) {
        const group = cyclist.group;
        // placeOnRoad trabaja en metros de arco de la curva; la ruta abierta convierte su distancia (con la salida
        // prolongada por detrás) a esos metros.
        const placement = placeOnRoad(this.routeCurve, {
            distance: this.route.distanceToMeters(distance),
            lane,
            scale: group.scale.x,
            speed,
            wheelbase: [BIKE.rearHub.z, BIKE.frontHub.z],
        }, _placement);
        group.position.copy(placement.position);
        group.rotation.order = 'YXZ';
        group.rotation.set(placement.pitch, placement.yaw, 0);
        const follow = Math.min(1, delta * 3.5);
        cyclist.bank = (cyclist.bank || 0) + (placement.bank - (cyclist.bank || 0)) * follow;
    }

    /**
     * El rival de la serie (tú, otro día): sale a tu altura y rueda con sus vatios sobre la misma carretera y con la
     * misma física, así que la distancia entre los dos es la diferencia real de la serie.
     */
    updateDuel(delta, active) {
        const { duelPower } = this.state;
        const running = Number.isFinite(duelPower);
        this.ghost.group.visible = running;
        if (!running) {
            this.duel = null;
            return;
        }
        // Cada serie empieza igualada, también si se enlazan dos sin descanso.
        if (this.duel?.series !== this.state.duelSeries) this.duel = null;
        const starting = !this.duel;
        this.duel ||= { series: this.state.duelSeries, distance: this.visualDistance, speed: this.playerSpeed };
        const { duel } = this;
        if (starting) {
            // Tu distancia ya lleva el avance de este fotograma: el rival no lo repite.
        } else if (active) {
            duel.speed = stepSpeed(duel.speed, {
                power: Math.max(0, duelPower),
                grade: this.gradeAt(duel.distance),
                mass: this.riderMass,
                cda: this.riderCda * (1 - 0.12 * (this.state.flow || 0)),
                dt: delta,
            });
            duel.distance += delta * duel.speed;
            this.ghost.crankAngle += delta * 85 * Math.PI * 2 / 60;
        } else {
            // En pausa los dos se quedan parados igual: reanudar no regala metros a nadie.
            duel.speed = this.playerSpeed;
            duel.distance += delta * duel.speed;
        }
        const drawn = this.visualDistance - drawnGap(this.visualDistance - duel.distance);
        this.ghost.wheelAngle = (this.ghost.wheelAngle || 0) + (active ? wheelStep(delta, duel.speed) : 0);
        this.placeCyclist(this.ghost, drawn, DUEL_LANE, duel.speed, delta);
        this.ghost.effort = duelPower / this.ftp;
        updateRiderStance(this.ghost, { grade: this.gradeAt(duel.distance), cadence: 85, power: duelPower, effort: this.ghost.effort, dt: delta });
        animateCyclist(this.ghost, this.ghost.crankAngle, duel.speed, 0.5, active, this.ghost.wheelAngle);
    }

    /** Metros que le sacas al rival de la serie (negativo si va delante); null si no hay duelo. */
    getDuelGap() {
        return this.duel && this.duel.series === this.state.duelSeries ? this.visualDistance - this.duel.distance : null;
    }

    updateRivals(delta, playerSpeed, active) {
        const enabled = this.state.raceEnabled !== false;
        const target = Number(this.state.targetPower) || 0;
        const playerPower = Math.max(0, Number(this.state.power) || 0);
        this.referencePower += (playerPower - this.referencePower) * Math.min(1, delta * 0.15);
        const reference = target > 0 ? target : Math.max(120, this.referencePower);
        const blockType = this.state.blockType;
        const surge = blockType === 'interval' || blockType === 'ramp';
        this.duelRoom += ((this.duel ? 1.1 : 0) - this.duelRoom) * Math.min(1, delta * 1.5);
        const entries = [{ name: 'Tú', gap: 0, isPlayer: true, color: 0x63e0b5 }];

        for (const rival of this.rivals) {
            const { config, cyclist, label } = rival;
            cyclist.group.visible = enabled;
            label.sprite.visible = enabled;
            if (!enabled) continue;
            const wave = 1 + Math.sin(this.elapsed * 0.23 + config.phase * 6.28) * 0.03;
            const tactic = config.attacker ? (surge ? 1.05 : 0.95) : 1;
            const rivalPower = reference * config.strength * wave * tactic;
            const base = playerPower > 40 ? playerPower : reference;
            const ratio = THREE.MathUtils.clamp(rivalPower / Math.max(base, 60), 0.75, 1.3);
            // Goma elástica suave: el pelotón nunca se pierde de vista (ajusta la potencia del rival, no su velocidad).
            let rubber = 1;
            if (rival.gap > 70) rubber = 1 - Math.min(0.35, (rival.gap - 70) / 250);
            if (rival.gap < -70) rubber = 1 + Math.min(0.35, (-70 - rival.gap) / 250);
            // Misma física que el jugador, con la pendiente de su punto del circuito.
            rival.speed = active
                ? stepSpeed(rival.speed || playerSpeed, {
                    power: base * ratio * rubber,
                    grade: this.gradeAt(rival.distance),
                    mass: RIVAL_MASS,
                    cda: 0.34,
                    dt: delta,
                })
                : 0;
            const speed = rival.speed;
            rival.distance += delta * speed;

            rival.gap = rival.distance - this.visualDistance;
            entries.push({ name: config.name, gap: rival.gap, color: config.color });

            const near = Math.abs(rival.gap) < 160;
            cyclist.group.visible = near;
            label.sprite.visible = Math.abs(rival.gap) < 75;
            if (!near) continue;
            // Tamaño angular constante: legible de lejos y discreta de cerca.
            const labelWidth = THREE.MathUtils.clamp(this.camera.position.distanceTo(cyclist.group.position) * 0.06, 1.2, 2.6);
            label.sprite.scale.set(labelWidth, labelWidth * (80 / 384) * 1.15, 1);

            // Metros que el rival lleva por delante de la cámara: a menos de 5 va abierto del todo.
            const ahead = rival.gap + CAMERA_PRESETS[this.cameraMode].distance;
            const wide = ahead < 0 ? 1 : 1 - THREE.MathUtils.smoothstep(ahead, 5, 11);
            // Durante un duelo, los de la derecha se abren un metro: ese carril es del rival de la serie.
            const ownLane = config.lane > 0 ? Math.min(RIVAL_WIDE_LANE, config.lane + this.duelRoom) : config.lane;
            const lane = THREE.MathUtils.lerp(ownLane, Math.sign(config.lane) * RIVAL_WIDE_LANE, wide);
            this.placeCyclist(cyclist, rival.distance, lane, speed, delta);
            const cameraDistance = this.camera.position.distanceTo(cyclist.group.position);
            const detailed = cameraDistance < RIVAL_DETAIL_DISTANCE + (rival.detailed ? 2 : 0);
            if (detailed !== rival.detailed) {
                rival.detailed = detailed;
                rival.smallParts.forEach((mesh) => { mesh.layers.set(detailed ? 0 : 1); }); // la cámara solo ve la capa 0
            }
            const cadence = 84 + Math.sin(this.elapsed * 0.4 + config.phase * 9) * 5 + (surge && config.attacker ? 6 : 0);
            rival.crank += delta * (active ? cadence * Math.PI * 2 / 60 : 0);
            rival.wheel = (rival.wheel || 0) + wheelStep(delta, speed);
            // Quien ataca se levanta a ratos; los demás ruedan sentados, cada cual con su energía.
            const attacking = Boolean(active && surge && config.attacker);
            cyclist.effort = attacking ? 1.1 : 0.5 + 0.3 * Math.abs(Math.sin(config.phase * 7));
            updateRiderStance(cyclist, { effort: cyclist.effort, dt: delta });
            animateCyclist(cyclist, rival.crank, speed, 0.5, active, rival.wheel);

            rival.labelClock += delta;
            if (rival.labelClock > 0.3) {
                rival.labelClock = 0;
                const meters = Math.round(Math.abs(rival.gap));
                const text = `${config.name}  ${rival.gap >= 0 ? '+' : '−'}${meters} m`;
                if (text !== rival.labelText) {
                    rival.labelText = text;
                    label.setText(text, rival.gap >= 0);
                }
            }
        }

        // Solo se etiquetan los dos rivales más cercanos: con más, los carteles se pisan.
        const labelled = new Set(this.rivals
            .filter(({ gap }) => Math.abs(gap) < 75)
            .sort((a, b) => Math.abs(a.gap) - Math.abs(b.gap))
            .slice(0, 2));
        // Un rival pegado a la cámara taparía media pantalla con su cartel.
        const gateAhead = this.seriesGate ? this.seriesGate.distance - this.visualDistance : Infinity;
        const gateClear = gateAhead < -5 || gateAhead > LABEL_GATE_DISTANCE;
        for (const rival of this.rivals) {
            const farEnough = this.camera.position.distanceTo(rival.cyclist.group.position) > 9;
            rival.label.sprite.visible = enabled && labelled.has(rival) && farEnough && gateClear;
        }

        entries.sort((a, b) => b.gap - a.gap);
        this.raceStatus = {
            rank: entries.findIndex((entry) => entry.isPlayer) + 1,
            total: entries.length,
            entries,
        };
    }

    // Clasificación en vivo para el HUD: posición, hueco y lista ordenada.
    getRaceStatus() {
        return this.raceStatus;
    }

    /**
     * Datos del minimapa: contorno de la ruta completa (plano XZ, se recalcula si cambia la ruta), longitud y la
     * posición (0..1) del jugador, los rivales y el fantasma sobre ella. La ruta es abierta (salida y meta).
     */
    getMapState() {
        if (!this.route) return null;
        const length = this.routeLength;
        if (!this.mapOutline) {
            const point = new THREE.Vector3();
            this.mapOutline = Array.from({ length: 161 }, (_, index) => {
                this.routeCurve.getPointAt(this.route.distanceToU((index / 160) * length), point);
                return { x: point.x, z: point.z };
            });
        }
        const along = (distance) => THREE.MathUtils.clamp(distance / length, 0, 1);
        const enabled = this.state.raceEnabled !== false;
        return {
            outline: this.mapOutline,
            closed: false,
            length,
            player: along(this.visualDistance),
            rivals: enabled ? this.rivals.map(({ distance, config }) => ({ t: along(distance), color: config.color })) : [],
            ghost: this.duel ? along(this.duel.distance) : null,
        };
    }

    // Pendiente (%) de la carretera a una distancia de la ruta (diferencia de cotas a ±4 m).
    gradeAt(distance) {
        return gradeAt(this.plan, distance);
    }

    /**
     * Perfil de la ruta del entrenamiento para el HUD: cota por tramo (se recalcula si cambia la ruta), longitud,
     * posición del jugador, pendiente actual, velocidad, distancia a la próxima cima (null si queda lejos) y la subida
     * en curso o siguiente (fracciones de la ruta).
     */
    getProfileState() {
        if (!this.plan) return null;
        const length = this.routeLength;
        if (!this.profileSamples) {
            this.profileSamples = Array.from({ length: 241 }, (_, index) => elevationAt(this.plan, (index / 240) * length));
        }
        const distance = THREE.MathUtils.clamp(this.visualDistance, 0, length);
        const climb = this.plan.climbs.find((candidate) => candidate.top > distance) || null;
        return {
            samples: this.profileSamples,
            length,
            position: distance / length,
            grade: this.playerGrade || 0,
            speed: this.playerSpeed || 0,
            toSummit: climb && distance >= climb.start - 400 ? climb.top - distance : null,
            climb: climb ? { start: climb.start / length, top: climb.top / length } : null,
        };
    }

    /** Velocidad con la que se mueve el ciclista en pantalla (m/s); el sonido ambiente la sigue. */
    getPlayerSpeed() {
        return this.playerSpeed || 0;
    }

    buildWeather() {
        this.weatherConfig = WEATHER[this.mission.world] || null;
        this.precipitation = null;
        if (!this.weatherConfig) return;
        this.precipitation = createPrecipitation({
            kind: this.weatherConfig.kind,
            count: Math.round(QUALITY_PRESETS[this.quality].precipitation * (this.weatherConfig.kind === 'snow' ? 0.9 : 2)),
        });
        this.scene.add(this.precipitation.object);
    }

    updateWeather(delta) {
        const config = this.weatherConfig;
        let target = 0;
        if (config?.kind === 'rain') {
            target = config.byBlock[this.state.blockType] ?? 0.5;
        } else if (config?.kind === 'snow') {
            const span = config.toProgress - config.fromProgress;
            target = THREE.MathUtils.clamp((this.state.progress - config.fromProgress) / span, 0, 1) * config.max;
        }
        this.wetness += (target - this.wetness) * (1 - Math.exp(-delta * 0.35));
        if (!this.precipitation) return;
        const fov = THREE.MathUtils.degToRad(this.camera.fov);
        this.precipitation.update({
            elapsed: this.elapsed,
            camera: this.camera,
            intensity: this.reducedMotion ? this.wetness * 0.3 : this.wetness,
            pixelScale: this.canvas.height / (2 * Math.tan(fov / 2)),
        });
    }

    update(next) {
        if (Number.isFinite(next.elapsed)) this.sessionElapsed = next.elapsed;
        this.state = { ...this.state, ...next };
    }

    setCameraMode(mode) {
        if (!CAMERA_PRESETS[mode]) return;
        this.cameraMode = mode;
    }

    setReducedMotion(enabled) {
        this.reducedMotion = Boolean(enabled);
        if (this.moteMaterial) this.moteMaterial.opacity = this.reducedMotion ? 0 : MOTE_OPACITY;
        if (this.particleMaterial) this.particleMaterial.opacity = this.reducedMotion ? 0 : 0.22;
        if (this.post) this.post.grade.uniforms.speedBlur.value = this.reducedMotion ? 0 : 0.08;
    }

    setQuality(quality) {
        const resolved = resolveQuality(quality);
        if (this.quality === resolved) return;
        this.quality = resolved;
        const preset = QUALITY_PRESETS[resolved];
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, preset.pixelRatio));
        this.renderer.shadowMap.enabled = preset.shadows;
        this.renderer.shadowMap.needsUpdate = true;
        this.configureShadows();

        // El mundo depende de la calidad (resolución del terreno, densidad de vegetación).
        this.disposeWorld();
        this.buildWorld();
        this.disposeParticles();
        this.buildFlowParticles();
        this.disposeRivals();
        this.buildRivals();
        this.precipitation?.dispose();
        this.buildWeather();
        this.setupPostProcessing();
        this.resize();
    }

    // Si la GPU no da la talla, baja la calidad sola en vez de dejar que la sesión vaya a tirones.
    monitorPerformance(rawMs) {
        // Un fotograma de más de 0,6 s es una pausa del navegador (pestaña oculta, ventana tapada), no una GPU lenta.
        if (document.hidden || rawMs <= 0 || rawMs > 600) {
            this.slowMs = 0;
            return;
        }
        this.perfElapsedMs += rawMs;
        if (this.perfElapsedMs < 6000) return; // la compilación de shaders al arrancar no cuenta
        this.frameAverageMs += (rawMs - this.frameAverageMs) * 0.05;
        this.slowMs = this.frameAverageMs > 30 ? this.slowMs + rawMs : Math.max(0, this.slowMs - rawMs);
        if (this.slowMs > 3000) {
            this.slowMs = 0;
            this.frameAverageMs = 16.7;
            this.degradeQuality();
        }
    }

    // Bajadas en caliente, sin reconstruir el mundo (reconstruirlo en una GPU que ya va justa empeora el tirón).
    degradeQuality() {
        const step = this.degradeStep || 0;
        this.degradeStep = step + 1;
        if (step === 0 && this.post) {
            this.post.dispose();
            this.post = null;
            this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1));
            this.resize();
        } else if (step <= 1 && this.pixelRatioScale === 1) {
            // Primero un poco de resolución: a 1080p ahorra más que las sombras y se nota mucho menos.
            this.degradeStep = 2;
            this.pixelRatioScale = 0.85;
            this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1) * this.pixelRatioScale);
            this.resize();
        } else if (step <= 2 && this.renderer.shadowMap.enabled) {
            this.degradeStep = 3;
            this.sunLight.castShadow = false;
            this.renderer.shadowMap.enabled = false;
            this.scene.traverse((object) => {
                const materials = Array.isArray(object.material) ? object.material : [object.material];
                materials.forEach((material) => { if (material) material.needsUpdate = true; });
            });
        } else if (this.pixelRatioScale > 0.7) {
            this.degradeStep = 4;
            this.pixelRatioScale = 0.7;
            this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1) * this.pixelRatioScale);
            this.resize();
        } else {
            return;
        }
        this.onQualityAdapt?.(this.quality, this.degradeStep);
    }

    draw(timestamp) {
        // Límite de 60 fps: en pantallas de 120-144 Hz se renderizaba el doble sin que se note.
        const interval = 1000 / 60;
        this.frameDebt = (this.frameDebt || 0) + (timestamp - (this.lastRafTimestamp ?? timestamp));
        this.lastRafTimestamp = timestamp;
        if (this.frameDebt < interval - 1) {
            this.frameId = requestAnimationFrame((nextTimestamp) => this.draw(nextTimestamp));
            return;
        }
        this.frameDebt = Math.min(this.frameDebt - interval, interval);
        this.monitorPerformance(timestamp - this.lastTimestamp);
        const delta = Math.min(0.05, Math.max(0, (timestamp - this.lastTimestamp) / 1000));
        this.lastTimestamp = timestamp;
        this.elapsed += delta;
        const active = !this.state.paused;
        // Velocidad con física: la potencia real empuja contra la pendiente, la rodadura y el aire. En el puerto se va
        // despacio y en la bajada se acelera aunque no se pedalee; el Flow alto es como ir a rueda (menos aire).
        const playerPower = active ? Math.max(0, Number(this.state.power) || 0) : 0;
        this.playerGrade = this.gradeAt(this.visualDistance);
        this.playerSpeed = active
            ? stepSpeed(this.playerSpeed, {
                power: playerPower,
                grade: this.playerGrade,
                mass: this.riderMass,
                cda: this.riderCda * (1 - 0.12 * (this.state.flow || 0)),
                dt: delta,
            })
            : this.playerSpeed * Math.max(0, 1 - delta * 2.5);
        const visualSpeed = this.playerSpeed;
        this.visualDistance += delta * visualSpeed;

        const { point: position, tangent: routeTangent } = this.roadFrame(this.visualDistance);
        const tangent = flattenTangent(routeTangent);
        const playerPosition = position.clone().add(new THREE.Vector3(0, ROAD_SURFACE_Y, 0));
        this.placeCyclist(this.player, this.visualDistance, 0, visualSpeed, delta);

        const cadence = active ? Math.max(0, Number(this.state.cadence) || 0) : 0;
        const crankSpeed = cadence > 0 ? visualCadence(cadence) * Math.PI * 2 / 60 : visualSpeed * 0.9;
        this.player.crankAngle += delta * crankSpeed;
        const power = active ? Number(this.state.power) || 0 : 0;
        this.player.effort = power / this.ftp;
        updateRiderStance(this.player, {
            grade: this.playerGrade,
            cadence,
            power,
            effort: this.player.effort,
            dt: delta,
        });
        // La rueda gira con la velocidad real (la de la física).
        this.player.wheelAngle = (this.player.wheelAngle || 0) + wheelStep(delta, visualSpeed);
        animateCyclist(this.player, this.player.crankAngle, visualSpeed, this.state.flow, active, this.player.wheelAngle);

        this.updateDuel(delta, active);
        this.updateRivals(delta, visualSpeed, active);
        this.updateWeather(delta);
        this.updateCamera(delta, playerPosition, tangent, visualSpeed);
        this.updateLighting(playerPosition);

        this.flowParticles.position.copy(playerPosition);
        this.flowParticles.position.y += 0.8;
        this.flowParticles.rotation.y = -this.elapsed * (0.25 + this.state.flow * 0.9);
        this.particleMaterial.opacity = this.reducedMotion
            ? 0
            : Math.max(0, Math.min(0.3, (this.state.flow - 0.62) * 0.8));
        this.particleMaterial.size = 0.05 + this.state.flow * 0.07;

        // El polvo deriva con el viento y se mantiene alrededor de la cámara.
        this.dustMotes.position.set(playerPosition.x, playerPosition.y, playerPosition.z);
        this.dustMotes.rotation.y = this.elapsed * 0.012;

        this.updateScenery(position);
        this.updateSeriesGate(delta);
        this.life.update();
        this.beacon.update(this.elapsed, delta);
        this.skyDome.material.uniforms.time.value = this.elapsed;
        this.skyDome.position.copy(this.camera.position);
        this.updateAtmosphere(delta);

        if (this.post) {
            this.post.grade.uniforms.speedBlur.value = this.reducedMotion
                ? 0
                : Math.min(0.1, visualSpeed / 22 * 0.05 * (0.6 + this.state.flow * 0.6));
            this.post.render(delta, this.elapsed);
        } else {
            this.renderer.render(this.scene, this.camera);
        }
        this.frameId = requestAnimationFrame((nextTimestamp) => this.draw(nextTimestamp));
    }

    updateCamera(delta, playerPosition, tangent, visualSpeed) {
        const motionScale = this.reducedMotion ? 0 : 1;
        // En la subida la cámara baja y mira hacia arriba (se ve la rampa); en la bajada se eleva y enseña el valle.
        const climbTarget = THREE.MathUtils.clamp((this.playerGrade || 0) / 7, -1, 1);
        this.cameraClimb = (this.cameraClimb || 0) + (climbTarget - (this.cameraClimb || 0)) * (1 - Math.exp(-delta * 0.8));
        const climb = this.cameraClimb;
        const base = CAMERA_PRESETS[this.cameraMode];
        const preset = {
            ...base,
            height: base.height * (1 - climb * 0.26),
            lookHeight: base.lookHeight + Math.max(0, climb) * 0.45,
        };
        const breathing = Math.sin(this.elapsed * 1.8) * 0.025 * motionScale * (0.2 + this.state.flow);
        const cameraTarget = playerPosition.clone()
            .add(tangent.clone().multiplyScalar(-preset.distance))
            .add(new THREE.Vector3(0, preset.height + breathing, 0));
        // La cámara nunca queda bajo el terreno (crestas, bajadas fuertes).
        cameraTarget.y = Math.max(cameraTarget.y, this.terrain.heightAt(cameraTarget.x, cameraTarget.z) + 1.2);
        const cameraDamping = 1 - Math.exp(-delta * (this.reducedMotion ? 10 : 6.8));
        const lookAt = this.roadFrame(this.visualDistance + preset.lookAhead).point
            .add(new THREE.Vector3(0, preset.lookHeight, 0));
        // Tras colocar al ciclista en otro punto de la ruta (reanudar) la cámara salta en vez de recorrer el camino.
        if (this.snapCamera || this.camera.position.distanceToSquared(cameraTarget) > 60 * 60) {
            this.snapCamera = false;
            this.camera.position.copy(cameraTarget);
            this.cameraLookTarget.copy(lookAt);
        }
        this.camera.position.lerp(cameraTarget, cameraDamping);
        this.cameraLookTarget.lerp(lookAt, 1 - Math.exp(-delta * 8.5));
        this.camera.lookAt(this.cameraLookTarget);

        // Inclinación lateral en las curvas (proporcional al giro del trazado).
        const farTangent = flattenTangent(this.roadFrame(this.visualDistance + 22).tangent);
        const turn = tangent.x * farTangent.z - tangent.z * farTangent.x;
        const bankTarget = THREE.MathUtils.clamp(turn * 0.55, -0.05, 0.05) * motionScale;
        this.cameraBank += (bankTarget - this.cameraBank) * (1 - Math.exp(-delta * 2.2));
        this.camera.rotateZ(this.cameraBank);

        // La velocidad abre ligeramente el campo de visión.
        const targetFov = preset.fov + Math.min(4.5, visualSpeed * 0.16) * motionScale;
        this.cameraFov += (targetFov - this.cameraFov) * (1 - Math.exp(-delta * 2.5));
        if (Math.abs(this.camera.fov - this.cameraFov) > 0.01) {
            this.camera.fov = this.cameraFov;
            this.camera.updateProjectionMatrix();
        }
    }

    // La luz sigue al ciclista y su frustum de sombras se ajusta al texel para no parpadear.
    updateLighting(focus) {
        const preset = QUALITY_PRESETS[this.quality];
        // La zona con sombras se adelanta: detrás de la cámara no sirve de nada.
        const target = this.roadFrame(this.visualDistance + preset.shadowExtent * 0.45).point;
        target.y = focus.y;
        if (preset.shadows) {
            const texel = (preset.shadowExtent * 2) / preset.shadowMap;
            const { right, up } = this.lightBasis;
            const r = target.dot(right);
            const u = target.dot(up);
            target.addScaledVector(right, Math.round(r / texel) * texel - r);
            target.addScaledVector(up, Math.round(u / texel) * texel - u);
        }
        this.sunLight.target.position.copy(target);
        this.sunLight.position.copy(target).addScaledVector(this.sunDirection, 190);
        this.sunLight.target.updateMatrixWorld();
    }

    updateAtmosphere(delta) {
        const palette = BLOCK_PALETTES[this.state.blockType] || BLOCK_PALETTES.steady;
        const worldFog = new THREE.Color(this.worldStyle.fog);
        const worldSky = new THREE.Color(this.worldStyle.sky);
        const goal = this.atmosphereTarget;
        goal.accent.set(palette.accent);
        goal.fog.copy(worldFog).lerp(new THREE.Color(palette.fog), palette.tint);
        goal.sky.copy(worldSky).lerp(new THREE.Color(palette.sky), palette.tint);
        goal.sun.set(this.worldStyle.sun.color).lerp(new THREE.Color(palette.sun), palette.tint);
        // La sesión es un día: el último tercio va cogiendo luz de tarde.
        const evening = smoothstep(0.6, 1, Number(this.state.progress) || 0) * 0.35;
        goal.fog.lerp(new THREE.Color(0xf6c79a), evening);
        goal.sun.lerp(new THREE.Color(0xffb878), evening);
        // El mal tiempo apaga los colores: cielo plomizo, niebla densa y luz difusa.
        const wet = this.wetness;
        const storm = this.weatherConfig?.kind === 'snow' ? 0xe1e8ee : 0x8d99a3;
        goal.fog.lerp(new THREE.Color(storm), wet * 0.65);
        goal.sky.lerp(new THREE.Color(this.weatherConfig?.kind === 'snow' ? 0x9fb0c0 : 0x56626d), wet * 0.6);
        goal.sun.lerp(new THREE.Color(0xdfe3e6), wet * 0.5);
        this.scene.fog.density = this.worldStyle.fogDensity * (1 + wet * 1.8);
        this.skyDome.material.uniforms.cloudCover.value = this.worldStyle.clouds - wet * 0.3;
        this.skyDome.material.uniforms.ridgeHaze.value = wet * 0.3;
        if (this.roadMaterial) {
            const rain = this.weatherConfig?.kind === 'rain' ? wet : 0;
            this.roadMaterial.roughness = 0.9 - rain * 0.5;
            this.roadMaterial.color.setScalar(1 - rain * 0.28);
        }

        const blend = Math.min(1, delta * 0.55);
        this.horizonColor.lerp(goal.fog, blend);
        this.zenithColor.lerp(goal.sky, blend);
        this.sunLight.color.lerp(goal.sun, blend);
        this.hemiLight.color.copy(this.zenithColor).lerp(new THREE.Color(0xffffff), 0.45);
        this.hemiLight.groundColor.copy(new THREE.Color(this.worldStyle.ground)).multiplyScalar(0.62);

        const intensity = 0.22 + this.state.flow * 0.78;
        this.player.accentMaterials.forEach((material) => {
            material.color.lerp(goal.accent, Math.min(1, delta * 3));
            material.emissive.lerp(goal.accent, Math.min(1, delta * 2));
        });
        this.player.accentMaterial.emissiveIntensity = 0.35 + intensity * 0.35;
        this.particleMaterial.color.lerp(goal.accent, Math.min(1, delta * 4));
        this.sunLight.intensity = this.worldStyle.sun.intensity * (0.92 + this.state.flow * 0.16) * (1 - wet * 0.45);
        this.renderer.toneMappingExposure = 0.98 + this.state.flow * 0.12;
    }

    resize() {
        const width = Math.max(1, this.canvas.clientWidth);
        const height = Math.max(1, this.canvas.clientHeight);
        this.renderer.setSize(width, height, false);
        this.post?.setSize(width, height);
        this.camera.aspect = width / height;
        this.applyFrameOffset(width, height);
        this.camera.updateProjectionMatrix();
    }

    /**
     * Sube la escena una fracción del alto de la pantalla para que el ciclista quede por encima del panel inferior
     * del HUD (solo hay panel ancho en escritorio). Desplaza el punto principal de la cámara: no cambia el encuadre.
     */
    setFrameOffset(fraction) {
        this.frameOffset = THREE.MathUtils.clamp(Number(fraction) || 0, 0, 0.3);
        this.resize();
    }

    applyFrameOffset(width, height) {
        const offset = Math.round(height * (this.frameOffset || 0));
        if (offset > 0) this.camera.setViewOffset(width, height, 0, offset, width, height);
        else this.camera.clearViewOffset();
    }

    destroy() {
        if (this.frameId) cancelAnimationFrame(this.frameId);
        window.removeEventListener('resize', this._boundResize);
        this.post?.dispose();
        this.disposeWorld();
        this.disposeParticles();
        this.disposeRivals();
        this.precipitation?.dispose();
        this.scene.traverse((object) => {
            if (!object.isMesh) return;
            object.geometry?.dispose?.();
            const materials = Array.isArray(object.material) ? object.material : [object.material];
            materials.forEach((material) => {
                material?.map?.dispose?.();
                material?.dispose?.();
            });
        });
        this.renderer.dispose();
    }
}

/** Mallas pequeñas de un ciclista (sin piel ni partes con hijos): de lejos no se ven y son la mayoría de las llamadas. */
function findSmallParts(group) {
    const parts = [];
    group.traverse((object) => {
        if (!object.isMesh || object.isSkinnedMesh) return;
        if (!object.geometry.boundingSphere) object.geometry.computeBoundingSphere();
        const scale = object.getWorldScale(new THREE.Vector3());
        const radius = object.geometry.boundingSphere.radius * Math.max(scale.x, scale.y, scale.z) / RIDER_SCALE;
        if (radius < SMALL_PART_RADIUS) parts.push(object);
    });
    return parts;
}

// Etiqueta flotante con el nombre y el hueco respecto al jugador.
function createNameLabel(name, colorHex) {
    const canvas = document.createElement('canvas');
    canvas.width = 384;
    canvas.height = 80;
    const context = canvas.getContext('2d');
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({ map: texture, transparent: true, depthWrite: false, fog: false });
    const sprite = new THREE.Sprite(material);
    sprite.scale.set(3.6, 0.75, 1);
    sprite.renderOrder = 8;
    const accent = `#${new THREE.Color(colorHex).getHexString()}`;
    const setText = (text, ahead) => {
        context.clearRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = 'rgba(8, 14, 18, 0.72)';
        context.beginPath();
        context.roundRect(6, 8, canvas.width - 12, canvas.height - 16, 26);
        context.fill();
        context.fillStyle = accent;
        context.fillRect(6, 8, 10, canvas.height - 16);
        context.fillStyle = ahead ? '#ffe2b3' : '#bfe6ff';
        context.font = '700 34px "Inter", "Helvetica Neue", Arial, sans-serif';
        context.textAlign = 'center';
        context.textBaseline = 'middle';
        context.fillText(text, canvas.width / 2 + 6, canvas.height / 2 + 1);
        texture.needsUpdate = true;
    };
    setText(name, true);
    return { sprite, setText, dispose: () => { texture.dispose(); material.dispose(); } };
}

let softDotTexture = null;
function getSoftDotTexture() {
    if (softDotTexture) return softDotTexture;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const context = canvas.getContext('2d');
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,1)');
    gradient.addColorStop(0.35, 'rgba(255,255,255,0.45)');
    gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient;
    context.fillRect(0, 0, 64, 64);
    softDotTexture = new THREE.CanvasTexture(canvas);
    softDotTexture.colorSpace = THREE.SRGBColorSpace;
    return softDotTexture;
}

// Giro de la rueda en este frame: lo que avanza la bici dividido por el radio real (con la escala del ciclista).
function wheelStep(delta, metersPerSecond) {
    return (delta * metersPerSecond) / (BIKE.wheelRadius * RIDER_SCALE);
}

function flattenTangent(tangent) {
    const horizontal = new THREE.Vector3(tangent.x, 0, tangent.z);
    if (horizontal.lengthSq() < 0.0001) return FORWARD_AXIS.clone();
    return horizontal.normalize();
}

function resolveQuality(quality) {
    if (QUALITY_PRESETS[quality]) return quality;
    const memory = Number(navigator.deviceMemory) || 4;
    const cores = Number(navigator.hardwareConcurrency) || 4;
    if (memory <= 2 || cores <= 2) return 'low';
    return 'medium';
}
