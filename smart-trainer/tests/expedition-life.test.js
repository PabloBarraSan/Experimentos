import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createLife, settlements } from '../src/expedition/scene/life.js';

const flat = () => ({ step: 5, length: 3000, elevations: Array(601).fill(0), climbs: [] });

function scene() {
    return {
        plan: flat(), world: new THREE.Group(), terrain: { heightAt: () => 0 },
        mission: { world: 'alpine' }, quality: 'high', routeSeed: 7,
        visualDistance: 170, beaconTarget: 200, seriesGate: { distance: 270 },
        roadFrame: d => ({ point: new THREE.Vector3(0,0,d), tangent: new THREE.Vector3(0,0,1) }),
    };
}

describe('Pueblos, cauces y público', () => {
    it('repite las ubicaciones por semilla y evita las subidas y las pendientes fuertes', () => {
        const plan = flat();
        plan.climbs.push({ start: 130, top: 530 });
        for (let i=106;i<150;i++) plan.elevations[i]=(i-106)*.35;
        const sites = settlements(plan, 51);
        expect(sites).toEqual(settlements(plan, 51));
        expect(sites[0].d).toBeGreaterThan(790);
        expect(sites[1].river).toBe(true);
    });

    it('deja libre todo el ancho del asfalto, incluso con dos grupos de público', () => {
        const ride = scene();
        const life = createLife(ride);
        life.reset();
        life.update();
        const matrix = new THREE.Matrix4();
        for (const mesh of ride.world.children.filter(m => m.isInstancedMesh)) {
            expect(mesh.count).toBeGreaterThan(0);
            expect(mesh.count).toBeLessThanOrEqual(mesh.instanceMatrix.count);
            for (let i=0;i<mesh.count;i++) {
                mesh.getMatrixAt(i,matrix);
                const box = new THREE.Box3(new THREE.Vector3(-.5,-.5,-.5),new THREE.Vector3(.5,.5,.5)).applyMatrix4(matrix);
                if (box.max.y >= 0) expect(box.min.x > 2.95 || box.max.x < -2.95).toBe(true);
            }
        }
        life.dispose();
        expect(ride.world.children).toHaveLength(0);
    });

    it('sustituye el cauce y las instancias al rehacer el recorrido', () => {
        const ride = scene();
        const life = createLife(ride);
        life.reset();
        const old = life.sites[1].d;
        ride.visualDistance = old-20;
        life.update();
        const water = ride.world.children.find(m => !m.isInstancedMesh);
        expect(water.position.z).toBe(old);
        ride.plan.climbs.push({ start: 120, top: 760 });
        life.reset();
        life.update();
        expect(water.visible).toBe(false);
        ride.terrain.reserve(ride.terrain,0,old);
        expect(ride.terrain.reserved).toBe(false);
        ride.visualDistance = life.sites[1].d-20;
        life.update();
        expect(water.position.z).toBe(life.sites[1].d);
        expect(ride.world.children).toHaveLength(3);
        life.dispose();
    });
});
