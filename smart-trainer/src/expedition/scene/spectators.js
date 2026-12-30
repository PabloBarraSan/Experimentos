import * as T from 'three';

const shirts = [0xff5934, 0x26bcb4, 0xfec838, 0x4264ae, 0xf4eee2, 0xce3765];
const skins = [0x995733, 0xf3b786, 0xc58254, 0xffc699];
const hair = [0x302525, 0x784736, 0xd79c54];

// Un solo cuerpo indexado por postura. Cada anillo sigue el eje local del miembro.
function spectator(pose) {
    const xyz = [], indices = [], parts = [];
    const far = pose === 'lejos';
    function sweep(path, part, sides = far ? 4 : 6, motion = 0, hand = false) {
        const points = path.map(p => new T.Vector3(...p.slice(0,3)));
        const tangent = new T.Vector3(), right = new T.Vector3(1,0,0), front = new T.Vector3();
        points.forEach((p,i) => {
            tangent.subVectors(points[i+1] || p, points[i-1] || p).normalize();
            front.crossVectors(right,tangent).normalize();
            right.crossVectors(tangent,front).normalize();
            const start = xyz.length/3;
            for (let j=0;j<sides;j++) {
                const a = j*Math.PI*2/sides;
                const [, , , radius, depth = radius] = path[i];
                const v = p.clone().addScaledVector(right,Math.cos(a)*radius).addScaledVector(front,Math.sin(a)*depth);
                xyz.push(v.x,v.y,v.z);
                parts.push(part,hand ? motion : i===path.length-1 ? motion : 0);
                if (!i) continue;
                const u = start+j, w = start+(j+1)%sides;
                indices.push(u-sides,u,w,w,w-sides,u-sides);
            }
        });
    }
    sweep([[0,.78,0,.16,.108],[0,.91,0,.159,.112]],3);
    sweep([[0,.83,0,.165,.115],[0,.99,0,.145,.105],[0,1.26,.012,.2,.125],[0,1.36,0,.195,.09],[0,1.41,0,.069]],0);
    sweep([[0,1.36,0,.065],[0,1.47,.01,.065],[0,1.51,.04,.092,.105],[0,1.62,.03,.106,.114],[0,1.69,0,.075]],1);
    sweep([[0,1.57,-.031,.109,.094],[0,1.65,.018,.118,.123],[0,1.716,.012,.081,.09],[0,1.74,0,0]],2);
    if (pose==='saludo') {
        sweep([[0,1.642,.014,.124,.128],[0,1.7,.01,.111],[0,1.752,0,.022]],0,7);
        sweep([[0,1.645,.13,.119,.1],[0,1.662,.13,.119,.1]],0,6);
    }
    for (const sign of [-1,1]) {
        const x = sign*.1, z = sign*.055;
        sweep([[x*1.52,.07,z,.043],[x*1.38,.29,z,.065],[x*1.29,.49,z+.04,.063],[x,.79,0,.094],[x*.78,.91,0,.09]],3);
        if (!far) {
            sweep([[x*1.52,.02,z+.05,.06,.122],[x*1.52,.078,z+.05,.064,.12],[x*1.52,.125,z,.043,.058]],3,5);
            sweep([[sign*.045,1.598,.131,.013],[sign*.045,1.615,.133,.012],[sign*.045,1.625,.13,0]],2,4);
        }
        const up = pose==='saludo' && sign===1, clap = pose==='aplauso';
        const elbow = up ? [.34,1.57,.12] : [sign*.235,1.055,clap ? .21 : .02];
        const hand = up ? [.28,1.86,.19] : clap ? [sign*.065,1.35,.38] : [sign*.21,.79,.112];
        const mid = elbow.map((v,i) => (v+[sign*.187,1.324,0][i])/2);
        sweep([[sign*.155,1.329,0,.065],[sign*.19,1.327,0,.092],[...mid,.074]],0);
        if (!far) sweep([[sign*.184,1.27,0,.046],[sign*.184,1.33,0,.084],[sign*.184,1.386,0,.058],[sign*.184,1.408,0,0]],0,5);
        sweep([[...mid,.061],[...elbow,.048],[...hand,.034]],1,far ? 4 : 5,up ? 1 : clap ? 2*sign : 0);
        if (!far) {
            const [a,b,c] = hand;
            sweep([[a,b-.06,c,.02],[a,b,c,.047,.034],[a,b+.078,c,.022]],1,4,up ? 1 : clap ? 2*sign : 0,true);
        }
    }
    const g = new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(xyz,3));
    g.setAttribute('part',new T.Float32BufferAttribute(parts,2));
    g.setIndex(indices);
    g.computeVertexNormals();
    return g;
}

export function spectators(world, clock) {
    const material = new T.MeshLambertMaterial();
    material.onBeforeCompile = shader => {
        shader.uniforms.seconds = clock;
        shader.vertexShader = `attribute vec2 part;
            attribute vec3 skin, hair;
            uniform float seconds;
        ` + shader.vertexShader.replace('#include <color_vertex>', `
            #include <color_vertex>
            if(part.x==1.) vColor.xyz=skin;
            if(part.x==2.) vColor.xyz=hair;
            if(part.x==3.) vColor.xyz=vec3(.025,.038,.071);
        `).replace('#include <begin_vertex>', `
            #include <begin_vertex>
            float phase=instanceMatrix[3].z*2.7+instanceMatrix[3].x;
            float t=seconds*(5.+sin(phase))+phase;
            transformed.z+=.02*sin(t)*smoothstep(.85,1.65,position.y);
            transformed.x+=abs(part.y)>1.5 ? part.y*.022*sin(2.*t) : part.y*.09*sin(t);
        `);
    };
    const groups = ['saludo','aplauso','reposo','lejos'].map(pose=>{
        const geometry = spectator(pose);
        for (const key of ['skin','hair']) geometry.setAttribute(key,new T.InstancedBufferAttribute(new Float32Array(48*3),3));
        const mesh = new T.InstancedMesh(geometry,material,48);
        world.add(mesh);
        return mesh;
    });
    const color = new T.Color();
    return {
        clear() { for (const mesh of groups) mesh.count=0; },
        add(base,k,side,far) {
            const mesh = groups[far ? 3 : k%3];
            const index = mesh.count++;
            base.rotation.y -= side*(Math.PI/2+.24+(k%7)*.09);
            const height=.86+k%11*.022;
            base.scale.set(.85+k%8*.04,height,1);
            base.updateMatrix();
            mesh.setMatrixAt(index,base.matrix);
            base.scale.setScalar(1);
            mesh.setColorAt(index,color.set(shirts[(k+Math.floor(k/3))%6]));
            color.set(skins[k%4]).toArray(mesh.geometry.attributes.skin.array,index*3);
            color.set(hair[Math.floor(k/4)%3]).toArray(mesh.geometry.attributes.hair.array,index*3);
        },
        finish() {
            for (const mesh of groups) {
                mesh.visible=mesh.count>0;
                mesh.boundingSphere=null;
                mesh.instanceMatrix.needsUpdate=true;
                if (mesh.instanceColor) mesh.instanceColor.needsUpdate=true;
                mesh.geometry.attributes.skin.needsUpdate=mesh.geometry.attributes.hair.needsUpdate=true;
            }
        },
        dispose() {
            for (const mesh of groups) {
                mesh.removeFromParent();
                mesh.geometry.dispose();
                mesh.dispose();
            }
            material.dispose();
        },
    };
}
