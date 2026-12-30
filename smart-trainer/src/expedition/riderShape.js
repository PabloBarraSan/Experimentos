/**
 * riderShape - Retoca una vez la malla del ciclista (rider.glb) al cargarla.
 *
 * En el modelo el maillot llega hasta el sillín y el culotte queda como dos perneras: visto desde detrás no hay
 * glúteos. Aquí el borde del maillot sube hasta la cintura, lo de debajo pasa a ser culotte y se le da volumen. Las
 * medidas son del modelo en reposo (m, de pie, mirando a +z).
 */

import * as THREE from 'three';

// Borde nuevo del maillot: altura en la espalda y en el vientre (sube por detrás, como al ir agachado).
const HEM = { back: 1.035, front: 0.965, backZ: -0.1, frontZ: 0.13 };
// Volumen de cada glúteo: centro, radio de influencia y cuánto sale.
const GLUTE = { x: 0.082, y: 0.925, z: -0.085, radius: new THREE.Vector3(0.075, 0.085, 0.09), push: 0.028, cleft: 0.045 };
// En la costura central del modelo hay algún vértice suelto que sobresale hacia atrás como una aguja.
const STRAY_Z = -0.108;
const WELD = 0.012; // m: vértices de prendas vecinas que comparten sombreado para que no se vea la unión

// Reparto cadera-muslo: el muslo manda del todo por debajo de `low` y nada por encima de `high`. Por detrás la zona es
// larga (el glúteo se estira al subir la rodilla) y por delante corta (el pliegue de la ingle).
const HINGE = { back: { low: 0.8, high: 0.985 }, front: { low: 0.86, high: 0.955 }, crotch: 0.035 };

const smooth = (value) => { const t = Math.min(1, Math.max(0, value)); return t * t * (3 - 2 * t); };

/** Altura del borde del maillot a la profundidad z. */
export function hemHeight(z) {
    const t = Math.min(1, Math.max(0, (z - HEM.backZ) / (HEM.frontZ - HEM.backZ)));
    return HEM.back + (HEM.front - HEM.back) * t;
}

/** Desplaza un punto de la malla en reposo para dar volumen al glúteo de su lado. */
export function gluteOffset(point, out = new THREE.Vector3()) {
    const side = Math.sign(point.x) || 1;
    const dx = (Math.abs(point.x) - GLUTE.x) / GLUTE.radius.x;
    const dy = (point.y - GLUTE.y) / GLUTE.radius.y;
    const dz = (point.z - GLUTE.z) / GLUTE.radius.z;
    const weight = Math.exp(-(dx * dx + dy * dy + dz * dz)) * smooth(Math.abs(point.x) / GLUTE.cleft);
    return out.set(side * 0.25, -0.12, -1).multiplyScalar(GLUTE.push * weight);
}

/** Parte del movimiento del muslo que sigue un punto de la malla en reposo (0 = pelvis, 1 = muslo). */
export function thighWeight(point) {
    const front = smooth((point.z + 0.07) / 0.13);
    const low = HINGE.back.low + (HINGE.front.low - HINGE.back.low) * front;
    const high = HINGE.back.high + (HINGE.front.high - HINGE.back.high) * front;
    const along = smooth((high - point.y) / (high - low));
    // La entrepierna se queda en el sillín; más abajo ya es la cara interior del muslo.
    const inner = Math.max(smooth(Math.abs(point.x) / HINGE.crotch), smooth((0.8 - point.y) / 0.06));
    return along * inner;
}

/**
 * Pesos de las dos piezas del culotte calculados solo por posición: donde se tocan se mueven igual y no se abre un
 * hueco al pedalear. Junto al borde del maillot se funden con los originales para que tampoco se separe de él.
 */
function blendHips(geometry, skeleton) {
    const bone = (name) => skeleton.bones.findIndex((item) => item.name.replace(/^mixamorig:?/, '') === name);
    const hips = bone('Hips');
    const legs = [bone('RightUpLeg'), bone('LeftUpLeg')];
    if (hips < 0 || legs.includes(-1)) return;
    const { position, skinIndex, skinWeight } = geometry.attributes;
    const weights = new THREE.BufferAttribute(new Float32Array(skinWeight.count * 4), 4);
    const point = new THREE.Vector3();
    for (let i = 0; i < position.count; i += 1) {
        point.fromBufferAttribute(position, i);
        const upper = smooth((hemHeight(point.z) - point.y) / 0.05);
        const total = new Map();
        const add = (index, weight) => { if (weight > 0) total.set(index, (total.get(index) || 0) + weight); };
        // De medio muslo hacia abajo mandan los pesos del modelo (rodilla).
        const mix = upper * smooth((point.y - 0.72) / 0.08);
        for (let k = 0; k < 4; k += 1) add(skinIndex.getComponent(i, k), skinWeight.getComponent(i, k) * (1 - mix));
        const thigh = thighWeight(point);
        add(legs[point.x > 0 ? 1 : 0], thigh * mix);
        add(hips, (1 - thigh) * mix);
        const best = [...total].sort((a, b) => b[1] - a[1]).slice(0, 4);
        const sum = best.reduce((acc, item) => acc + item[1], 0) || 1;
        for (let k = 0; k < 4; k += 1) {
            skinIndex.setComponent(i, k, best[k]?.[0] ?? 0);
            weights.setComponent(i, k, (best[k]?.[1] ?? 0) / sum);
        }
    }
    geometry.setAttribute('skinWeight', weights);
}

function findMesh(root, materialName) {
    let found = null;
    root.traverse((object) => {
        if (!found && object.isSkinnedMesh && object.material?.name.replace(/\.\d+$/, '') === materialName) found = object;
    });
    return found;
}

// Geometría con solo los triángulos de `triangles` y los vértices que usan.
function extract(geometry, triangles) {
    const remap = new Map();
    const index = triangles.map((vertex) => {
        if (!remap.has(vertex)) remap.set(vertex, remap.size);
        return remap.get(vertex);
    });
    const result = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(geometry.attributes)) {
        const { itemSize } = attribute;
        const array = new attribute.array.constructor(remap.size * itemSize);
        const target = new THREE.BufferAttribute(array, itemSize, attribute.normalized);
        remap.forEach((to, from) => {
            for (let k = 0; k < itemSize; k += 1) target.setComponent(to, k, attribute.getComponent(from, k));
        });
        result.setAttribute(name, target);
    }
    result.setIndex(index);
    return result;
}

// El dobladillo antiguo del maillot (y 0,90) queda despegado del culotte: se posa sobre él y la arruga desaparece.
function settleOn(geometry, base) {
    const { position } = geometry.attributes;
    const source = base.attributes.position;
    const index = base.index.array;
    const triangles = [];
    for (let i = 0; i < index.length; i += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(source, index[i + k]));
        if (Math.max(a.y, b.y, c.y) > 0.85) triangles.push(new THREE.Triangle(a, b, c));
    }
    const point = new THREE.Vector3();
    const candidate = new THREE.Vector3();
    const nearest = new THREE.Vector3();
    for (let i = 0; i < position.count; i += 1) {
        point.fromBufferAttribute(position, i);
        const weight = smooth((0.955 - point.y) / 0.035);
        if (weight === 0) continue;
        let best = Infinity;
        for (const triangle of triangles) {
            triangle.closestPointToPoint(point, candidate);
            const distance = candidate.distanceToSquared(point);
            if (distance < best) { best = distance; nearest.copy(candidate); }
        }
        if (best < 0.04 ** 2) {
            point.lerp(nearest, weight);
            position.setXYZ(i, point.x, point.y, point.z);
        }
    }
}

// Normales comunes a varias geometrías: los vértices que casi coinciden comparten la suya.
function weldNormals(geometries) {
    const entries = [];
    for (const geometry of geometries) {
        const original = geometry.attributes.normal.clone();
        geometry.computeVertexNormals();
        const { position, normal } = geometry.attributes;
        for (let i = 0; i < position.count; i += 1) {
            entries.push({
                normal,
                i,
                p: new THREE.Vector3().fromBufferAttribute(position, i),
                // El sentido lo da la normal original: algunas caras del dobladillo miran hacia dentro.
                n: new THREE.Vector3().fromBufferAttribute(normal, i),
                o: new THREE.Vector3().fromBufferAttribute(original, i),
            });
        }
    }
    const sum = new THREE.Vector3();
    for (const entry of entries) {
        sum.copy(entry.n);
        for (const other of entries) {
            if (other === entry || other.o.dot(entry.o) < 0.3) continue;
            const distance = other.p.distanceTo(entry.p);
            if (distance < WELD) sum.addScaledVector(other.n, 1 - distance / WELD);
        }
        sum.normalize();
        entry.normal.setXYZ(entry.i, sum.x, sum.y, sum.z);
    }
}

/** Sube el maillot, alarga el culotte y modela los glúteos. No hace nada si el modelo no trae esas piezas. */
export function shapeRider(root) {
    const jersey = findMesh(root, 'TopMain');
    const bib = findMesh(root, 'Bib');
    if (!jersey?.geometry.index || !bib) return false;

    const { position } = jersey.geometry.attributes;
    const index = Array.from(jersey.geometry.index.array);
    const upper = [];
    const lower = [];
    for (let i = 0; i < index.length; i += 3) {
        const triangle = index.slice(i, i + 3);
        const y = triangle.reduce((sum, vertex) => sum + position.getY(vertex), 0) / 3;
        const z = triangle.reduce((sum, vertex) => sum + position.getZ(vertex), 0) / 3;
        (y < hemHeight(z) ? lower : upper).push(...triangle);
    }
    if (!lower.length || !upper.length) return false;
    // Los vértices de la frontera se llevan al borde: el dobladillo queda recto y no en dientes de sierra.
    const upperVertices = new Set(upper);
    for (const vertex of new Set(lower)) {
        if (upperVertices.has(vertex)) position.setY(vertex, hemHeight(position.getZ(vertex)));
    }

    const seatGeometry = extract(jersey.geometry, lower);
    const jerseyGeometry = extract(jersey.geometry, upper);
    jerseyGeometry.computeVertexNormals();
    jersey.geometry = jerseyGeometry;
    const seat = new THREE.SkinnedMesh(seatGeometry, bib.material);
    seat.name = 'BibSeat';
    jersey.parent.add(seat);
    seat.bind(jersey.skeleton, jersey.bindMatrix);

    if (bib.geometry.index) settleOn(seatGeometry, bib.geometry);
    blendHips(seatGeometry, jersey.skeleton);
    blendHips(bib.geometry, bib.skeleton);
    const point = new THREE.Vector3();
    const offset = new THREE.Vector3();
    for (const geometry of [seatGeometry, bib.geometry]) {
        const attribute = geometry.attributes.position;
        for (let i = 0; i < attribute.count; i += 1) {
            point.fromBufferAttribute(attribute, i);
            if (Math.abs(point.x) < 0.03) point.z = Math.max(point.z, STRAY_Z);
            point.add(gluteOffset(point, offset));
            attribute.setXYZ(i, point.x, point.y, point.z);
        }
    }
    weldNormals([seatGeometry, bib.geometry]);
    return true;
}
