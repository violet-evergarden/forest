import * as THREE from 'three';
import { RNG, clamp, lerp, smoothstep } from '../core/noise';
import { ANCIENT_TREE_POS, WORLD } from '../world/config';
import { heightAt } from '../world/heightfield';
import type { ColliderGrid } from '../player/colliders';
import { GeoBuilder, addTube, randomDir, smoothPath, type RGB } from './geometry';
import type { PlantMaterials } from './materials';
import { addFoliageCard } from './trees';

export interface AncientTreeHandle {
  group: THREE.Group;
  canopyCenter: THREE.Vector3;
  height: number;
  /** 树洞正前方的世界坐标（用于放置萤火 / 交互提示） */
  hollowWorld: THREE.Vector3;
  update(elapsed: number): void;
}

function makeCavityGeometry(rx: number, ry: number, radius: number): THREE.BufferGeometry {
  const b = new GeoBuilder();
  const segU = 14;
  const segV = 18;
  const base = 0;
  const n = new THREE.Vector3(0, 0, 1);
  for (let j = 0; j <= segV; j++) {
    const v = j / segV;
    const y = (v - 0.5) * 2 * ry;
    // 顶部略收窄成拱形
    const arch = 1 - 0.18 * smoothstep(0.2, 1.0, (v - 0.5) * 2);
    for (let i = 0; i <= segU; i++) {
      const u = i / segU;
      const x = (u - 0.5) * 2 * rx * arch;
      const z = Math.sqrt(Math.max(radius * radius - x * x, 0.5)) + 0.06;
      b.pos.push(x, y, z);
      b.nor.push(n.x, n.y, n.z);
      b.uv.push(u, v);
      b.col.push(1, 1, 1);
      b.wind.push(0);
    }
  }
  for (let j = 0; j < segV; j++) {
    for (let i = 0; i < segU; i++) {
      const a = base + j * (segU + 1) + i;
      const bb = a + 1;
      const c = a + segU + 1;
      const d = c + 1;
      b.idx.push(a, bb, c, bb, d, c);
    }
  }
  return b.build();
}

const cavityMat = new THREE.ShaderMaterial({
  uniforms: {
    uInner: { value: new THREE.Color(0x000000) },
    uOuter: { value: new THREE.Color(0x160e09) },
    uGlow: { value: 0.0 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform vec3 uInner;
    uniform vec3 uOuter;
    uniform float uGlow;
    varying vec2 vUv;
    void main() {
      vec2 p = (vUv - 0.5) * 2.0;
      float d = length(vec2(p.x * 1.15, p.y * 0.82));
      vec3 c = mix(uInner, uOuter, smoothstep(0.2, 1.0, d));
      // 幽深洞底一点微弱的暖色（仿佛通向树心）
      c += vec3(0.085, 0.05, 0.02) * (1.0 - smoothstep(0.0, 0.55, d)) * (0.3 + uGlow);
      // 越往下越黑
      c *= mix(0.55, 1.0, smoothstep(-0.9, 0.6, p.y));
      gl_FragColor = vec4(c, 1.0);
    }
  `,
  side: THREE.FrontSide,
});

function angleDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

export function createAncientTree(mats: PlantMaterials, colliders: ColliderGrid): AncientTreeHandle {
  const rng = new RNG(88231);
  const bx = ANCIENT_TREE_POS.x;
  const bz = ANCIENT_TREE_POS.z;
  const baseY = heightAt(bx, bz) - 0.25;
  // 朝向出生点方向
  const yaw = Math.atan2(WORLD.spawn.x - bx, WORLD.spawn.z - bz);
  const cosY = Math.cos(yaw);
  const sinY = Math.sin(yaw);

  const worldToLocal = (wx: number, wz: number): [number, number] => [wx * cosY - wz * sinY, wx * sinY + wz * cosY];
  const localToWorld = (lx: number, lz: number): [number, number] => [bx + lx * cosY + lz * sinY, bz - lx * sinY + lz * cosY];

  const group = new THREE.Group();
  group.name = 'ancient-tree';
  group.position.set(bx, baseY, bz);
  group.rotation.y = yaw;

  const trunkB = new GeoBuilder();
  const leafB = new GeoBuilder();
  const drapeB = new GeoBuilder();

  // ---------------------------------------------------------------------
  // 巨干
  // ---------------------------------------------------------------------
  const trunkCtrl = [
    new THREE.Vector3(0, -3.0, 0),
    new THREE.Vector3(1.1, 4.5, 0.4),
    new THREE.Vector3(-0.7, 11.0, 1.0),
    new THREE.Vector3(0.9, 17.5, -0.5),
    new THREE.Vector3(0.1, 23.5, 0.3),
    new THREE.Vector3(1.0, 28.0, 0.8),
    new THREE.Vector3(0.2, 31.0, 0.2),
  ];
  const trunkRad = [8.6, 6.9, 6.0, 5.3, 4.6, 3.8, 2.7];
  const trunk = smoothPath(trunkCtrl, trunkRad, 5);
  const ancientBarkCol = (t: number, ang: number, p: THREE.Vector3): RGB => {
    // 根部与裂缝处稍暗，向上略亮，混入苔藓绿
    const moss = smoothstep(0.25, 0.85, Math.sin(ang * 2.0 + t * 6.0) * 0.5 + 0.5) * (1 - smoothstep(0.0, 0.35, t)) * 0.42;
    const k = 0.72 + 0.22 * t + 0.06 * Math.sin(ang * 3 + t * 10);
    const y = p.y;
    const green = smoothstep(16, 4, y) * 0.22;
    return [lerp(k * 0.98, 0.55, moss + green * 0.5), lerp(k * 0.95, 0.74, moss + green * 0.6), lerp(k * 0.9, 0.4, moss + green * 0.4)];
  };
  addTube(trunkB, trunk.points, trunk.radii, {
    radialSeg: 20,
    lump: 0.1,
    vScale: 5.5,
    uRepeat: 4,
    colorFn: ancientBarkCol,
    seed: 4.2,
  });

  // ---------------------------------------------------------------------
  // 板根褶皱（基部的巨大根鳍）
  // ---------------------------------------------------------------------
  const finCount = 9;
  const FRONT_ANGLE = Math.PI / 2; // 局部 +Z：朝向出生点的树洞正面
  for (let i = 0; i < finCount; i++) {
    const a = (i / finCount) * Math.PI * 2 + rng.float(-0.2, 0.2);
    // 树洞正面留出缺口，避免板根遮挡洞口
    if (Math.abs(angleDiff(a, FRONT_ANGLE)) < 0.62) continue;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const reach = rng.float(10.5, 13.2);
    const bend = rng.float(-1.2, 1.2);
    const pts = [
      new THREE.Vector3(dx * 4.4, 5.2 + rng.float(-0.8, 0.8), dz * 4.4),
      new THREE.Vector3(dx * 6.6, 2.0, dz * 6.6),
      new THREE.Vector3(dx * reach * 0.86 - dz * bend * 0.3, -0.4, dz * reach * 0.86 + dx * bend * 0.3),
      new THREE.Vector3(dx * reach, -1.6, dz * reach),
    ];
    const rr = smoothPath(pts, [rng.float(1.9, 2.6), rng.float(1.7, 2.2), rng.float(1.1, 1.5), 0.45], 3);
    addTube(trunkB, rr.points, rr.radii, {
      radialSeg: 8,
      lump: 0.12,
      vScale: 3.4,
      uRepeat: 2,
      colorFn: (t, ang, p) => {
        const moss = smoothstep(0.1, 0.8, Math.sin(ang * 1.3 + i) * 0.5 + 0.5) * smoothstep(6, 0.5, p.y) * 0.45;
        const k = 0.72 + 0.15 * t;
        return [lerp(k * 0.98, 0.5, moss), lerp(k * 0.95, 0.72, moss), lerp(k * 0.9, 0.36, moss)];
      },
      seed: 10 + i,
    });
  }

  // ---------------------------------------------------------------------
  // 盘绕巨根（贴合地形）
  // ---------------------------------------------------------------------
  const rootCount = 11;
  for (let i = 0; i < rootCount; i++) {
    const aRaw = (i / rootCount) * Math.PI * 2 + rng.float(-0.16, 0.16);
    // 让正面两条巨根向两侧分开，形成通向树洞的天然入口
    const rel = angleDiff(aRaw, FRONT_ANGLE);
    if (Math.abs(rel) < 0.5) continue;
    const a = Math.abs(rel) < 0.9 ? FRONT_ANGLE + Math.sign(rel) * 0.72 : aRaw;
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const reach = rng.float(17, 27);
    const swirl = rng.float(-0.35, 0.35) + (i % 2 ? 0.22 : -0.22);
    const r0 = rng.float(1.35, 2.15);
    const pts: THREE.Vector3[] = [];
    const wpts: THREE.Vector3[] = [];
    const N = 6;
    for (let k = 0; k <= N; k++) {
      const t = k / N;
      const ang = a + swirl * t * t;
      const rad = lerp(7.2, reach, Math.pow(t, 0.86));
      const lx = Math.cos(ang) * rad + Math.sin(t * 6 + i) * 1.1 * t;
      const lz = Math.sin(ang) * rad + Math.cos(t * 5 + i * 2) * 1.1 * t;
      const [wx, wz] = localToWorld(lx, lz);
      const gy = heightAt(wx, wz) - baseY;
      const lift = lerp(1.6, 0.12, Math.pow(t, 0.7)) + Math.sin(t * 9 + i) * 0.2 * (1 - t);
      const p = new THREE.Vector3(lx, gy + lift, lz);
      pts.push(p);
      wpts.push(new THREE.Vector3(wx, gy, wz));
    }
    const radii = pts.map((_, k) => lerp(r0, 0.16, Math.pow(k / N, 0.8)));
    const rr = smoothPath(pts, radii, 3);
    addTube(trunkB, rr.points, rr.radii, {
      radialSeg: 9,
      lump: 0.11,
      vScale: 3.2,
      uRepeat: 2,
      colorFn: (t, ang, p) => {
        const moss = smoothstep(0.3, 0.95, Math.sin(ang + i * 2.0) * 0.5 + 0.5) * (0.35 + 0.35 * t);
        const k = 0.7 + 0.14 * t;
        return [lerp(k * 0.97, 0.48, moss), lerp(k * 0.94, 0.7, moss), lerp(k * 0.88, 0.34, moss)];
      },
      seed: 20 + i,
    });
    // 为巨根添加碰撞（每 2.4 米一个圆）
    for (let k = 1; k <= 8; k++) {
      const t = k / 9;
      const ang = a + swirl * t * t;
      const rad = lerp(7.2, reach, Math.pow(t, 0.86));
      const lx = Math.cos(ang) * rad;
      const lz = Math.sin(ang) * rad;
      const [wx, wz] = localToWorld(lx, lz);
      const r = lerp(r0, 0.3, Math.pow(t, 0.8)) + 0.15;
      colliders.addCircle(wx, wz, r * 0.85);
    }
  }

  // 主干碰撞
  colliders.addCircle(bx, bz, 7.4);

  // ---------------------------------------------------------------------
  // 树洞（面向出生点的大树洞 + 侧面小树洞）
  // ---------------------------------------------------------------------
  const hollowLocal = new THREE.Vector3();
  const addHollow = (
    dirAngle: number,
    centerY: number,
    rx: number,
    ry: number,
    trunkRadiusAtY: number,
    seed: number,
    isMain: boolean,
  ) => {
    const sub = new THREE.Group();
    sub.rotation.y = dirAngle;
    const cav = new THREE.Mesh(makeCavityGeometry(rx, ry, trunkRadiusAtY), cavityMat);
    cav.position.set(0, centerY, 0);
    cav.name = isMain ? 'ancient-hollow-main' : 'ancient-hollow-small';
    sub.add(cav);
    // 树洞边缘：一圈盘结的树皮与根须
    const archB = new GeoBuilder();
    const ringPts: THREE.Vector3[] = [];
    const ringRad: number[] = [];
    const steps = 34;
    for (let i = 0; i <= steps + 2; i++) {
      const ang = (i / steps) * Math.PI * 2;
      const wob = 1 + 0.06 * Math.sin(ang * 3 + seed) + 0.04 * Math.sin(ang * 5 - seed);
      const px = Math.cos(ang) * rx * 1.02 * wob;
      const py = Math.sin(ang) * ry * 1.02 * wob;
      const archTop = 1 - 0.14 * smoothstep(0.25, 1.0, py / ry);
      const x2 = px * archTop;
      const pz = Math.sqrt(Math.max(trunkRadiusAtY * trunkRadiusAtY - x2 * x2, 0.4)) + 0.22 + 0.12 * Math.sin(ang * 2);
      ringPts.push(new THREE.Vector3(x2, centerY + py, pz));
      ringRad.push((0.42 + 0.22 * Math.max(0, Math.sin(ang))) * (isMain ? 1.0 : 0.8));
    }
    addTube(archB, ringPts, ringRad, {
      radialSeg: 7,
      lump: 0.12,
      vScale: 2.4,
      uRepeat: 2,
      colorFn: (t) => [0.78, 0.74, 0.66],
      seed: seed,
    });
    // 树洞两侧垂下的须根
    for (let s = 0; s < 6; s++) {
      const side = s % 2 ? 1 : -1;
      const yy = centerY + rng.float(1.2, ry * 0.9);
      const x0 = side * rx * (0.9 + rng.float(-0.05, 0.1));
      const z0 = Math.sqrt(Math.max(trunkRadiusAtY * trunkRadiusAtY - x0 * x0, 0.4)) + 0.3;
      const len = rng.float(1.4, 3.2);
      const pts = [
        new THREE.Vector3(x0, yy + 0.5, z0),
        new THREE.Vector3(x0 + side * rng.float(0.1, 0.5), yy - len * 0.4, z0 + 0.35),
        new THREE.Vector3(x0 + side * rng.float(-0.2, 0.4), yy - len, z0 + 0.5),
      ];
      const rr = smoothPath(pts, [0.18, 0.13, 0.04], 3);
      addTube(archB, rr.points, rr.radii, { radialSeg: 5, lump: 0.1, colorFn: () => [0.52, 0.58, 0.36], seed: seed + s });
    }
    const archMesh = new THREE.Mesh(archB.build(), mats.barkAncient);
    archMesh.castShadow = true;
    archMesh.receiveShadow = true;
    sub.add(archMesh);
    group.add(sub);
    if (isMain) {
      hollowLocal.set(0, centerY - 0.4, trunkRadiusAtY + 1.4);
    }
  };
  addHollow(0, 5.2, 2.85, 4.35, 6.95, 3.3, true);
  addHollow(2.35, 3.9, 1.25, 2.1, 6.95, 7.1, false);
  addHollow(-2.2, 4.1, 1.05, 1.8, 7.0, 9.4, false);

  // ---------------------------------------------------------------------
  // 巨大枝干
  // ---------------------------------------------------------------------
  interface Cluster {
    c: THREE.Vector3;
    r: number;
  }
  const clusters: Cluster[] = [];
  const boughCount = 7;
  for (let i = 0; i < boughCount; i++) {
    const a = (i / boughCount) * Math.PI * 2 + 0.35 + rng.float(-0.2, 0.2);
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const reach = rng.float(19, 27);
    const rise = rng.float(11, 16);
    const startY = rng.float(22.5, 27.5);
    const start = new THREE.Vector3(dx * 1.4, startY, dz * 1.4 + 0.4);
    const p1 = new THREE.Vector3(dx * reach * 0.3, startY + rise * 0.42, dz * reach * 0.3);
    const p2 = new THREE.Vector3(dx * reach * 0.68 + dz * rng.float(-2.5, 2.5), startY + rise * 0.86, dz * reach * 0.68 - dx * rng.float(-2.5, 2.5));
    const p3 = new THREE.Vector3(dx * reach, startY + rise, dz * reach);
    const rr = smoothPath([start, p1, p2, p3], [2.3, 1.7, 1.15, 0.5, 0.14], 4);
    addTube(trunkB, rr.points, rr.radii, {
      radialSeg: 11,
      lump: 0.1,
      vScale: 4.0,
      uRepeat: 2,
      colorFn: (t, ang, p) => {
        const moss = smoothstep(0.2, 0.9, Math.sin(ang * 1.5 + i) * 0.5 + 0.5) * 0.35;
        const k = 0.72 + 0.16 * t;
        return [lerp(k * 0.96, 0.46, moss), lerp(k * 0.93, 0.68, moss), lerp(k * 0.87, 0.33, moss)];
      },
      seed: 40 + i,
    });
    // 分叉副枝
    const forkBase = rr.points[Math.floor(rr.points.length * 0.58)].clone();
    const fa = a + rng.float(0.45, 0.75) * (i % 2 ? 1 : -1);
    const fl = rng.float(8, 13.5);
    const forkEnd = forkBase.clone().add(new THREE.Vector3(Math.cos(fa) * fl, rng.float(5.5, 9), Math.sin(fa) * fl));
    const forkMid = forkBase.clone().lerp(forkEnd, 0.5);
    forkMid.y += 1.4;
    const fr = smoothPath([forkBase, forkMid, forkEnd], [1.05, 0.68, 0.3, 0.1], 3);
    addTube(trunkB, fr.points, fr.radii, {
      radialSeg: 8,
      lump: 0.1,
      vScale: 3.6,
      colorFn: (_t, ang) => {
        const moss = smoothstep(0.3, 0.9, Math.sin(ang + i) * 0.5 + 0.5) * 0.3;
        return [lerp(0.8, 0.46, moss), lerp(0.78, 0.68, moss), lerp(0.72, 0.33, moss)];
      },
      seed: 60 + i,
    });
    clusters.push({ c: p3.clone().add(new THREE.Vector3(0, 2.4, 0)), r: rng.float(7.0, 8.8) });
    clusters.push({ c: forkEnd.clone().add(new THREE.Vector3(0, 1.8, 0)), r: rng.float(5.6, 7.2) });
  }
  const top = new THREE.Vector3(0.6, 37.5, 0.5);
  clusters.push({ c: top, r: 9.4 });
  clusters.push({ c: new THREE.Vector3(-8, 40, 5), r: 7.4 });
  clusters.push({ c: new THREE.Vector3(7, 42, -6), r: 7.2 });
  clusters.push({ c: new THREE.Vector3(3, 45, 4), r: 6.8 });

  // 顶冠叶簇：巨大的叶片卡片层层叠叠
  const canopyCenter = new THREE.Vector3(0.4, 38.5, 0.4);
  for (let ci = 0; ci < clusters.length; ci++) {
    const { c, r } = clusters[ci];
    const count = ci < 2 ? 18 : 16;
    for (let k = 0; k < count; k++) {
      const dir = randomDir(rng);
      if (dir.y < -0.6) dir.y *= -0.55;
      const rr = r * (0.38 + 0.62 * Math.sqrt(rng.float(0, 1)));
      const pos = new THREE.Vector3(c.x + dir.x * rr, c.y + dir.y * rr * 0.72, c.z + dir.z * rr);
      const lum = clamp(0.68 + 0.28 * (dir.y * 0.45 + 0.5) + rng.float(-0.05, 0.07) + 0.04 * (k / count), 0.55, 1.08);
      const size = rng.float(4.6, 6.6) * (ci >= clusters.length - 4 ? 1.05 : 1.0);
      const wind = 0.26 + 0.42 * (rr / r);
      addFoliageCard(leafB, pos, dir, size, size * rng.float(0.86, 1.1), rng, lum, wind, canopyCenter);
    }
  }

  // 低垂的宽叶 / 藤蔓叶团：挂在枝干下方与树洞上方
  for (let k = 0; k < 26; k++) {
    const a = rng.float(0, Math.PI * 2);
    const rad = rng.float(10, 25);
    const pos = new THREE.Vector3(Math.cos(a) * rad, rng.float(26.5, 35), Math.sin(a) * rad);
    const lum = rng.float(0.6, 0.92);
    const size = rng.float(3.2, 4.6);
    addFoliageCard(drapeB, pos, new THREE.Vector3(Math.cos(a) * 0.4, -0.5, Math.sin(a) * 0.4), size, size * 1.1, rng, lum, 0.55 + 0.25 * rng.float(0, 1), canopyCenter);
  }
  // 树洞上方的垂叶，增强幽深氛围
  for (let k = 0; k < 8; k++) {
    const pos = new THREE.Vector3(rng.float(-6.5, 6.5), rng.float(8.8, 12.5), 7.4 + rng.float(0, 2.2));
    const size = rng.float(2.6, 3.6);
    addFoliageCard(drapeB, pos, new THREE.Vector3(rng.float(-0.3, 0.3), -0.1, 0.8), size, size * 1.1, rng, rng.float(0.55, 0.82), 0.6, new THREE.Vector3(0, 14, 2));
  }

  const trunkMesh = new THREE.Mesh(trunkB.build(), mats.barkAncient);
  trunkMesh.castShadow = true;
  trunkMesh.receiveShadow = true;
  trunkMesh.name = 'ancient-trunk';
  group.add(trunkMesh);

  const canopyMesh = new THREE.Mesh(leafB.build(), mats.oakLeaf);
  canopyMesh.castShadow = true;
  canopyMesh.receiveShadow = true;
  canopyMesh.name = 'ancient-canopy';
  group.add(canopyMesh);

  const drapeMesh = new THREE.Mesh(drapeB.build(), mats.broadLeaf);
  drapeMesh.castShadow = true;
  drapeMesh.receiveShadow = true;
  group.add(drapeMesh);

  // 世界坐标：树冠中心与树洞
  const [hx, hz] = localToWorld(hollowLocal.x, hollowLocal.z);
  const hollowWorld = new THREE.Vector3(bx + hollowLocal.x * cosY + hollowLocal.z * sinY, baseY + hollowLocal.y, bz - hollowLocal.x * sinY + hollowLocal.z * cosY);
  void hx;
  void hz;

  return {
    group,
    canopyCenter: new THREE.Vector3(bx, baseY + canopyCenter.y, bz),
    height: baseY + 50,
    hollowWorld,
    update(elapsed: number) {
      cavityMat.uniforms.uGlow.value = 0.25 + 0.25 * Math.sin(elapsed * 0.7);
    },
  };
}
