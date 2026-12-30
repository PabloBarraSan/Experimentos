import { spectators } from './spectators.js';
import * as T from 'three';
import { gradeAt } from '../workoutTerrain.js';
import { smoothstep } from './noise.js';

// Fachada, teja, carpintería y altura de la cubierta.
const styles = {
    aurora: [0xffe6bc, 0xa44630, 0x307069, 0.46],
    mist: [0xe1d7bc, 0x384853, 0x694036, 0.68],
    north: [0xa43831, 0x343741, 0xfff0d7, 0.78],
    autumn: [0xe2ad69, 0x634436, 0x38473a, 0.55],
    alpine: [0xfff3df, 0x534038, 0x783c27, 0.64],
    olive: [0xfff4db, 0xcd633c, 0x296387, 0.29],
};

export function settlements(plan, seed) {
    const sites = [];
    let next = 180 + seed % 21;
    for (let d = next; d + 45 < plan.length; d += 10) {
        if (d < next) continue;
        if (plan.climbs.some(c => d + 45 >= c.start && d - 45 <= c.top)) continue;
        let flat = true;
        for (let x = d - 45; x <= d + 45; x += 5) {
            if (Math.abs(gradeAt(plan, x)) > 1.65) flat = false;
        }
        if (!flat) continue;
        const river = sites.length % 2 === 1;
        sites.push({ d, river });
        next = d + (river ? 950 + seed % 400 : 220);
    }
    return sites;
}

export function frame(ride, d, offset) {
    const { point, tangent } = ride.roadFrame(d);
    const yaw = Math.atan2(tangent.x, tangent.z);
    const x = point.x + Math.cos(yaw) * offset;
    const z = point.z - Math.sin(yaw) * offset;
    return { x, z, yaw, y: point.y };
}

// Índice de las reservas en planta. El cauce se excava en el terreno, nunca en el perfil del entreno.
function reserves(sites) {
    const cells = new Map();
    const key = (x,z) => Math.floor(x/128)*100000 + Math.floor(z/128);
    for (const site of sites) {
        for (const dx of [-100,0,100]) for (const dz of [-100,0,100]) {
            const id = key(site.x+dx,site.z+dz);
            const list = cells.get(id) || [];
            if (!list.includes(site)) list.push(site);
            cells.set(id,list);
        }
    }
    return (terrain,x,z) => {
        terrain.reserved = false;
        const list = cells.get(key(x,z));
        if (!list) return;
        for (const s of list) {
            apply(terrain,x,z,s);
            if (terrain.reserved) break;
        }
    };
    function apply(terrain,x,z,s) {
        const along = (x-s.x)*s.sin+(z-s.z)*s.cos;
        const a = Math.abs(along);
        const b = Math.abs((x-s.x)*s.cos-(z-s.z)*s.sin);
        if (!s.river) {
            terrain.reserved = a < 51 && b < 23;
        } else if (a < 34 && b < 95) {
            terrain.reserved = true;
            const lateral = (x-s.x)*s.cos-(z-s.z)*s.sin;
            const blend = (1-smoothstep(3,14,Math.abs(along-bend(lateral))))*(1-smoothstep(50,84,b));
            terrain.fieldHeight += (s.y-4-terrain.fieldHeight)*blend;
        }
    }
}

const stone = 0xb6ab98, iron = 0x253341, cream = 0xffedc4;
function bend(b) { return 7*Math.sin(b*.105)+2*Math.sin(b*.24); }

export function createLife(ride) {
    const [wall,roof,trim,pitch] = styles[ride.mission.world] || styles.aurora;
    const low = ride.quality === 'low';
    const cube = new T.BoxGeometry();
    const material = new T.MeshLambertMaterial();
    const clock = { value: 0 };
    const crowdMesh = spectators(ride.world,clock);
    const people = material.clone();
    people.onBeforeCompile = shader => {
        shader.uniforms.lifeTime = clock;
        shader.vertexShader = 'uniform float lifeTime;\n' + shader.vertexShader.replace('#include <begin_vertex>', `
            #include <begin_vertex>
            float phase = instanceMatrix[3].x + instanceMatrix[3].z;
            if (length(instanceMatrix[0].xyz)>1.) {
                float u=position.x+.5;
                transformed.y*=1.-u*.92;
                transformed.z+=u*2.*sin(4.*lifeTime+phase+u*5.);
            }
        `);
    };
    const town = new T.InstancedMesh(cube,material,1100);
    const fans = new T.InstancedMesh(new T.BoxGeometry(1,1,1,4),people,48);
    const water = new T.Mesh(new T.PlaneGeometry(174,49), new T.MeshPhongMaterial({
        color: 0x367383, shininess: 50, specular: 0x99cad4,
    }));
    water.material.onBeforeCompile = shader => {
        shader.uniforms.lifeTime = clock;
        shader.vertexShader = 'varying vec2 river;\n' + shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n river = position.xy;');
        shader.fragmentShader = 'varying vec2 river; uniform float lifeTime;\n' + shader.fragmentShader.replace('#include <normal_fragment_maps>', `
            #include <normal_fragment_maps>
            vec2 p = river;
            float w = sin(p.y*4.+sin(p.x*1.6+lifeTime)+lifeTime)*sin(p.y*8.-p.x*.6);
            normal = normalize(normal + vec3(.025*w,0.,.04*w));
            diffuseColor.rgb += .018*w + .06*smoothstep(.86,1.,w) + .09*abs(p.y)/29.;
        `);
    };
    ride.world.add(town,fans,water);
    const local = new T.Object3D(), base = new T.Object3D(), matrix = new T.Matrix4(), color = new T.Color();
    let batch, previous, lastFans;
    function anchor(d,offset,ground=true) {
        const {x,y,z,yaw} = frame(ride,d,offset);
        base.position.set(x,ground ? ride.terrain.heightAt(x,z) : y,z);
        base.rotation.y = yaw;
        base.updateMatrix();
    }
    function box(x,y,z,w,h,l,c,angle=0) {
        local.position.set(x,y,z);
        local.scale.set(w,h,l);
        local.rotation.z = angle;
        local.updateMatrix();
        batch.setMatrixAt(batch.count,matrix.multiplyMatrices(base.matrix,local.matrix));
        batch.setColorAt(batch.count++,color.set(c));
    }
    function finish() {
        batch.visible = batch.count > 0;
        batch.instanceMatrix.needsUpdate = true;
        if (batch.instanceColor) batch.instanceColor.needsUpdate = true;
        batch.boundingSphere = null;
    }
    function village(d,near) {
        for (const side of [-1,1]) {
            for (let i=-2;i<=2;i++) {
                const tower = i===1 && side===1;
                const h = tower ? 12 : 4.7 + ((i+2+side+ride.routeSeed)%3)*.65;
                anchor(d+i*17+side*3,side*(12+Math.abs(i)%2*2));
                box(0,h/2-1,0,6,h+2,7,tower ? cream : wall);
                box(0,.15,0,6.2,1.3,7.2,stone);
                for (const sign of [-1,1]) {
                    box(sign*1.7,h+1.7*Math.tan(pitch),0,3.55/Math.cos(pitch),.32,8,roof,-sign*pitch);
                    if (near) {
                        for (const level of [1.65,h-1.3]) {
                            box(-side*3.03,level,sign*2,.15,1.5,1.95,trim);
                            box(-side*3.12,level,sign*2,.1,1.35,1,0x263e48);
                            box(-side*3.2,level-.74,sign*2,.28,.12,1.4,cream);
                        }
                    }
                }
                // Frontón escalonado bajo las dos vertientes.
                for (let j=0;j<5;j++) box(0,h+(j+.5)*.62*Math.tan(pitch),0,5.65-j*1.22,.64*Math.tan(pitch),6.98,wall);
                if (near) {
                    box(0,2.85,0,6.2,.19,7.16,trim);
                    for (const x of [-1.52,1.52]) {
                        for (const y of [1.53,h-1.1]) {
                            box(x,y,-3.56,1.63,1.55,.14,trim);
                            box(x,y,-3.65,1.04,1.36,.1,iron);
                            box(x,y,-3.72,.065,1.36,.06,cream);
                            box(x,y,-3.72,1.04,.065,.06,cream);
                            box(x,y-.8,-3.68,1.86,.13,.34,stone);
                        }
                    }
                    if (pitch>.5) {
                        box(-side*3.48,2.86,0,1.2,.2,6.6,trim);
                        box(-side*4,3.32,0,.12,.8,6.6,trim);
                    }
                }
                box(-side*3.05,1,0,.2,2.4,1.26,trim);
                box(1,h+1.4,2,.75,3,.8,stone);
                if (tower) {
                    box(0,h-2,-3.55,1.1,2.6,.15,iron);
                    box(0,h+3.45,0,.2,3.8,.2,iron);
                    box(0,h+4.7,0,1.55,.18,.2,iron);
                }
                if (!near) continue;
                anchor(d+i*17,side*7.6);
                box(0,1.85,0,.12,4.3,.12,iron);
                box(0,4,0,.46,.65,.46,cream);
                box(0,4.4,0,.66,.15,.66,iron);
                for (const j of [-3,0,3]) box(0,.45,j,.17,1.55,.17,trim);
                for (const y of [.5,1]) box(0,y,0,.1,.13,6.2,trim);
            }
        }
        anchor(d-43,-7.5);
        box(0,1,0,.12,3,.12,iron);
        box(0,2.25,0,2.05,1.07,.1,iron);
        box(0,2.25,0,1.91,.92,.12,cream);
        for (const x of [-.5,0,.5]) box(x,2.2,-.08,.38,x===0?.6:.36,.1,iron);
    }
    function bridge(s) {
        water.visible = true;
        water.position.set(s.x,s.y-1.75,s.z);
        water.rotation.set(-Math.PI/2,s.yaw,0,'YXZ');
        for (let i=0;i<48;i++) {
            const b=(i%2 ? 1 : -1)*(6+(i%24)*1.8);
            const a=bend(b)+(i%4<2 ? 1 : -1)*(7+Math.sin(i*17));
            base.position.set(s.x+b*s.cos+a*s.sin,s.y-1.95,s.z-b*s.sin+a*s.cos);
            base.rotation.set(i*.51,i,i*.31);
            base.updateMatrix();
            box(0,0,0,.7+i%3*.31,.8,1.1,i%2 ? 0x746e63 : 0x99978c);
        }
        base.rotation.set(0,0,0);
        for (let j=-16;j<=16;j+=4) {
            anchor(s.d+j,0,false);
            box(0,-.65,0,7.65,1,4.25,0x787777);
            for (const side of [-1,1]) {
                const x=side*3.71;
                box(x,.04,0,.42,.87,4.25,stone);
                box(x,.93,0,.18,.15,4.25,iron);
                box(x,.7,0,.22,.72,.22,iron);
                if (j%16===0) box(side*3,-2.8,0,1.6,5,2,stone);
            }
        }
    }
    function onBridge(d,margin=0) {
        return ride.life?.sites.some(s=>s.river && Math.abs(s.d-d)<19+margin);
    }
    function crowd(d) {
        const n = low ? 4 : ride.quality==='high' ? 10 : 8;
        for (const side of [-1,1]) {
            for (let i=0;i<n;i++) {
                const k = ((ride.routeSeed+i*37+side*13)>>>0)%97;
                const at=d-5-i*1.45+.32*Math.sin(k);
                if (onBridge(at)) continue;
                anchor(at,side*(4.15+.76*Math.abs(Math.sin(k*7))),false);
                base.position.y-=.46;
                crowdMesh.add(base,k,side,d-ride.visualDistance>65);
            }
            if (onBridge(d-9,5)) continue;
            anchor(d-6,side*5.4,false);
            box(0,1.3,0,.07,4,.07,iron);
            if (side<0) {
                base.rotation.y+=Math.PI;
                base.updateMatrix();
            }
            box(.68,2.88,0,1.36,.82,.055,side>0 ? 0x37ebb9 : 0xff8249);
            anchor(d-9,side*3.66,false);
            box(0,.17,0,.08,.82,6,0x146579);
            for (let i=-2;i<=2;i++) box(0,.18,i,.1,.16,.68,cream);
        }
    }
    return {
        reset() {
            this.sites = settlements(ride.plan,ride.routeSeed).map(site=>{
                const f = frame(ride,site.d,0);
                return {...site,...f,sin:Math.sin(f.yaw),cos:Math.cos(f.yaw)};
            });
            ride.terrain.reserve = reserves(this.sites);
            previous = lastFans = undefined;
        },
        update() {
            clock.value = ride.reducedMotion ? 0 : ride.elapsed;
            const pos = ride.visualDistance;
            const s = this.sites.find(site=>!site.river && site.d>pos-85 && site.d<pos+300);
            const river = this.sites.find(site=>site.river && site.d>pos-85 && site.d<pos+300);
            const near = s && s.d-pos < (low ? 90 : 155);
            const key = String(s?.d)+near+String(river?.d);
            if (previous!==key) {
                previous=key;
                batch=town;
                batch.count=0;
                water.visible=false;
                if (river) bridge(river);
                if (s) village(s.d,near);
                finish();
            }
            const gate = ride.seriesGate?.distance;
            const top = ride.beaconTarget;
            const targets = [gate,top].filter(d=>d!=null && d>40 && d>pos-22 && d<pos+175);
            if (targets.length===2 && Math.abs(gate-top)<32) targets.pop();
            const id = targets.map(d=>Math.round(d*4)*2+Number(d-pos>65)).join(',');
            if (id===lastFans) return;
            lastFans=id;
            crowdMesh.clear();
            batch=fans;
            batch.count=0;
            for (const d of targets) crowd(d);
            crowdMesh.finish();
            finish();
        },
        dispose() {
            for (const mesh of [town,fans,water]) {
                mesh.removeFromParent();
                mesh.dispose?.();
                mesh.material.dispose();
            }
            crowdMesh.dispose();
            fans.geometry.dispose();
            cube.dispose();
            water.geometry.dispose();
            ride.terrain.reserve=null;
        },
    };
}
