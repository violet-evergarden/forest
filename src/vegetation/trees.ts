import * as THREE from 'three';
import { RNG, clamp, lerp, smoothstep } from '../core/noise';
import { GeoBuilder, addTube, randomDir, smoothPath, type RGB } from './geometry';

export type TreeKind = 'oak' | 'maple' | 'pine' | 'fir';

export interface TreeAsset {
  trunk: THREE.BufferGeometry;
  canopy: THREE.BufferGeometry;
}

export interface TreeVariantDef {
  kind: TreeKind;
  seed: number;
  near: TreeAsset;
  far: TreeAsset;
  trunkRadius: number;
  height: number;
  canopyRadius: number;
}

const UP = new THREE.Vector3(0, 1, 0);

// ---------------------------------------------------------------------------
// 通用叶片卡片
// ---------------------------------------------------------------------------

export function addFoliageCard(
  b: GeoBuilder,
  pos: THREE.Vector3,
  normalHint: THREE.Vector3,
  sizeW: number,
  sizeH: number,
  rng: RNG,
  lum: number,
  wind: number,
  canopyCenter: THREE.Vector3,
  detail = 2,
) {
  const n = normalHint.clone().addScaledVector(randomDir(rng), 0.5).normalize();
  if (Math.abs(n.y) > 0.95) n.x += 0.35;
  n.normalize();
  const right = new THREE.Vector3().crossVectors(UP, n);
  if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
  right.normalize();
  const up = new THREE.Vector3().crossVectors(n, right).normalize();
  const roll = rng.float(-Math.PI, Math.PI);
  const c = Math.cos(roll);
  const s = Math.sin(roll);
  const right2 = right.clone().multiplyScalar(c).addScaledVector(up, s);
  const up2 = up.clone().multiplyScalar(c).addScaledVector(right, -s);

  const normalDir = pos.clone().sub(canopyCenter);
  normalDir.y = normalDir.y * 0.65 + 2.0;
  normalDir.normalize();

  b.gridCard(
    pos,
    right2,
    up2,
    sizeW,
    sizeH,
    (u, v) => {
      const k = clamp(lum * (0.8 + 0.24 * v + 0.05 * u), 0.45, 1.25);
      return [k * 0.97, k, k * 0.9];
    },
    (u, v) => wind + 0.18 * v,
    { bulge: sizeW * 0.11, segU: detail, segV: detail, normalDir, normalBlend: 0.7 },
  );
}

/** 从枝干基部向外生长的针叶卡片（松 / 杉） */
function addSprayCard(
  b: GeoBuilder,
  base: THREE.Vector3,
  yaw: number,
  length: number,
  width: number,
  droop: number,
  roll: number,
  lum: number,
  windBase: number,
  windTip: number,
  colorTint: RGB = [0.96, 1.0, 0.9],
) {
  const along = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
  const side = new THREE.Vector3(-Math.sin(yaw), 0, Math.cos(yaw));
  const cosR = Math.cos(roll);
  const sinR = Math.sin(roll);
  const cross = side.clone().multiplyScalar(cosR).addScaledVector(UP, sinR);
  const faceN = new THREE.Vector3().crossVectors(along, cross).normalize();
  const soft = new THREE.Vector3(along.x * 0.35, 0.9, along.z * 0.35).normalize();
  if (faceN.dot(soft) < 0) faceN.negate();
  const shadeN = faceN.clone().lerp(soft, 0.72).normalize();

  const segU = 2;
  const segV = 2;
  const baseIndex = b.vertexCount;
  const p = new THREE.Vector3();
  for (let j = 0; j <= segV; j++) {
    const tv = j / segV;
    for (let i = 0; i <= segU; i++) {
      const tu = i / segU;
      p.copy(base)
        .addScaledVector(along, length * tu)
        .addScaledVector(UP, -droop * length * tu * tu)
        .addScaledVector(cross, (tv - 0.5) * width * (0.66 + 0.34 * tu));
      const k = lum * (0.74 + 0.32 * tu + 0.08 * (tv - 0.5));
      b.pushVertex(p, shadeN, tu, tv, [k * colorTint[0], k * colorTint[1], k * colorTint[2]], lerp(windBase, windTip, tu));
    }
  }
  for (let i = 0; i < segU; i++) {
    for (let j = 0; j < segV; j++) {
      const a = baseIndex + i * (segV + 1) + j;
      const c = a + (segV + 1);
      const d = c + 1;
      const e = a + 1;
      b.idx.push(a, e, c, e, d, c);
    }
  }
}

// ---------------------------------------------------------------------------
// 阔叶树：橡树 / 枫树
// ---------------------------------------------------------------------------

interface BroadleafCfg {
  kind: 'oak' | 'maple';
  height: number;
  trunkRadius: number;
  canopyRadius: number;
  clusters: number;
  cardsPerCluster: number;
  cardSize: number;
  spread: number;
}

function buildBroadleaf(cfg: BroadleafCfg, seed: number, lod: 0 | 1): TreeAsset {
  const rng = new RNG(seed);
  const trunkB = new GeoBuilder();
  const leafB = new GeoBuilder();
  const { height: H, trunkRadius: r0, canopyRadius: cR } = cfg;
  const isOak = cfg.kind === 'oak';

  // ---- 主干 ----
  const forkY = H * (isOak ? 0.58 : 0.55);
  const leanX = rng.float(-0.9, 0.9) * (isOak ? 1.0 : 0.7);
  const leanZ = rng.float(-0.8, 0.8) * (isOak ? 1.0 : 0.7);
  const trunkBase = [
    new THREE.Vector3(0, -0.7, 0),
    new THREE.Vector3(leanX * 0.08, H * 0.13, leanZ * 0.08),
    new THREE.Vector3(leanX * 0.32 - 0.22, H * 0.29, leanZ * 0.32 + 0.16),
    new THREE.Vector3(leanX * 0.62 + 0.14, H * 0.44, leanZ * 0.62 - 0.1),
    new THREE.Vector3(leanX * 0.93, forkY, leanZ * 0.93),
    new THREE.Vector3(leanX * 1.02, forkY + H * 0.11, leanZ * 1.0),
  ];
  const flare = isOak ? 1.85 : 1.55;
  const trunkRadii = [r0 * flare, r0 * 1.14, r0, r0 * 0.88, r0 * 0.74, r0 * 0.5];
  const trunk = smoothPath(trunkBase, trunkRadii, lod ? 1 : 2);
  const barkColor = (t: number, _a: number, _p: THREE.Vector3): RGB => {
    const k = 0.8 + 0.18 * t;
    return isOak ? [k * 0.98, k * 0.95, k * 0.9] : [k * 1.02, k * 0.99, k * 0.93];
  };
  addTube(trunkB, trunk.points, trunk.radii, {
    radialSeg: lod ? 5 : 8,
    lump: 0.085,
    vScale: 2.6,
    colorFn: barkColor,
    seed: seed * 0.013,
    // 树干只有轻微弹性摆动：根部 0，向上按高度平方增长
    windFn: (t) => Math.pow(t, 1.8) * 0.36,
  });

  // ---- 板根 / 表层树根 ----
  const rootCount = isOak ? 5 : 4;
  for (let k = 0; k < rootCount; k++) {
    const a = (k / rootCount) * Math.PI * 2 + rng.float(-0.28, 0.28);
    const dx = Math.cos(a);
    const dz = Math.sin(a);
    const len = r0 * rng.float(3.0, 4.6) * cfg.spread;
    const start = new THREE.Vector3(dx * r0 * 0.7, 0.35, dz * r0 * 0.7);
    const side = new THREE.Vector3(-dz, 0, dx);
    const pts = [
      start,
      new THREE.Vector3(dx * len * 0.3 + side.x * len * 0.08, 0.22, dz * len * 0.3 + side.z * len * 0.08),
      new THREE.Vector3(dx * len * 0.68 - side.x * len * 0.06, -0.05, dz * len * 0.68 - side.z * len * 0.06),
      new THREE.Vector3(dx * len, -0.5, dz * len),
    ];
    const rr = smoothPath(pts, [r0 * 0.52, r0 * 0.38, r0 * 0.2, 0.035], lod ? 1 : 2);
    addTube(trunkB, rr.points, rr.radii, {
      radialSeg: lod ? 4 : 5,
      lump: 0.1,
      vScale: 1.6,
      colorFn: (_t, _a, p) => {
        const k = clamp(0.62 + p.y * 0.35, 0.58, 0.86);
        return [k, k * 0.96, k * 0.88];
      },
      seed: seed + k,
    });
  }

  // ---- 树冠簇中心 ----
  const cc = new THREE.Vector3(leanX * 1.05, H * 0.83, leanZ * 1.0);
  const clusterCount = lod ? Math.max(5, cfg.clusters - 2) : cfg.clusters;
  interface Cluster {
    c: THREE.Vector3;
    r: number;
  }
  const clusters: Cluster[] = [];
  for (let i = 0; i < clusterCount; i++) {
    let c: THREE.Vector3;
    let rad: number;
    if (i === 0) {
      c = cc.clone().add(new THREE.Vector3(rng.float(-0.4, 0.4), H * 0.05, rng.float(-0.4, 0.4)));
      rad = cR * 0.48;
    } else {
      const ang = ((i - 1) / (clusterCount - 1)) * Math.PI * 2 + rng.float(-0.36, 0.36);
      const ringR = cR * cfg.spread * (i % 2 === 0 ? rng.float(0.46, 0.6) : rng.float(0.28, 0.44));
      const cy = H * (0.74 + rng.float(-0.05, 0.12));
      c = new THREE.Vector3(cc.x + Math.cos(ang) * ringR, cy, cc.z + Math.sin(ang) * ringR);
      rad = cR * rng.float(0.37, 0.46);
    }
    clusters.push({ c, r: rad });
  }

  // ---- 主枝 ----
  const mainCount = lod ? 4 : Math.min(6, clusterCount - 1);
  // 按方位角均匀选择若干外侧簇
  for (let bi = 0; bi < mainCount; bi++) {
    const cl = clusters[1 + ((bi * 2) % (clusters.length - 1))];
    const tStart = rng.float(0.36, 0.58);
    const si = Math.floor(tStart * (trunk.points.length - 1));
    const start = trunk.points[si].clone();
    const end = cl.c.clone();
    end.y -= cl.r * 0.15;
    const mid = start.clone().lerp(end, 0.5);
    mid.y += 0.7 + start.distanceTo(end) * 0.09;
    const side = new THREE.Vector3().subVectors(end, start).cross(UP).normalize();
    mid.addScaledVector(side, rng.float(-0.7, 0.7));
    const br = smoothPath([start, mid, end], [r0 * 0.5, r0 * 0.3, 0.05], lod ? 1 : 2);
    addTube(trunkB, br.points, br.radii, {
      radialSeg: lod ? 4 : 5,
      lump: 0.08,
      vScale: 1.8,
      colorFn: () => [0.8, 0.78, 0.73],
      seed: seed + bi * 3,
      windFn: (t) => 0.16 + 0.34 * Math.pow(t, 1.3),
    });
    // 分叉小枝
    if (!lod) {
      const forkStart = br.points[Math.floor(br.points.length * 0.55)].clone();
      const other = clusters[1 + ((bi * 2 + 1 + clusters.length) % (clusters.length - 1))];
      const end2 = other.c.clone().lerp(forkStart, 0.15);
      const mid2 = forkStart.clone().lerp(end2, 0.5);
      mid2.y += 0.5;
      const br2 = smoothPath([forkStart, mid2, end2], [r0 * 0.24, r0 * 0.14, 0.035], 1);
      addTube(trunkB, br2.points, br2.radii, { radialSeg: 4, lump: 0.08, vScale: 1.8, colorFn: () => [0.78, 0.76, 0.71], seed: seed + bi, windFn: (t) => 0.34 + 0.28 * t });
    }
  }

  // ---- 叶簇卡片 ----
  const cardsBase = lod ? Math.max(4, Math.round(cfg.cardsPerCluster * 0.46)) : cfg.cardsPerCluster;
  for (let ci = 0; ci < clusters.length; ci++) {
    const { c, r } = clusters[ci];
    const count = cardsBase + (ci === 0 ? 1 : 0);
    for (let k = 0; k < count; k++) {
      const dir = randomDir(rng);
      if (dir.y < -0.55) dir.y *= -0.6;
      const rr = r * (0.4 + 0.6 * Math.sqrt(rng.float(0, 1)));
      const pos = new THREE.Vector3(c.x + dir.x * rr, c.y + dir.y * rr * 0.8, c.z + dir.z * rr);
      const normalHint = dir.clone().normalize();
      const lum = clamp(0.66 + 0.3 * (dir.y * 0.4 + 0.5) + rng.float(-0.05, 0.07) + 0.05 * (k / count), 0.55, 1.05);
      const wind = 0.32 + 0.46 * (rr / r);
      const size = cfg.cardSize * (lod ? 1.42 : 1.0) * rng.float(0.84, 1.18);
      addFoliageCard(leafB, pos, normalHint, size, size * rng.float(0.9, 1.1), rng, lum, wind, cc, lod ? 1 : 2);
    }
  }

  return { trunk: trunkB.build(), canopy: leafB.build() };
}

// ---------------------------------------------------------------------------
// 松树
// ---------------------------------------------------------------------------

function buildPine(seed: number, lod: 0 | 1): TreeAsset {
  const rng = new RNG(seed);
  const trunkB = new GeoBuilder();
  const leafB = new GeoBuilder();
  const H = 19.5;
  const r0 = 0.38;
  const bendX = rng.float(-0.7, 0.7);
  const bendZ = rng.float(-0.6, 0.6);

  const trunkBase = [
    new THREE.Vector3(0, -0.7, 0),
    new THREE.Vector3(bendX * 0.15, H * 0.16, bendZ * 0.15),
    new THREE.Vector3(bendX * 0.42 + 0.15, H * 0.36, bendZ * 0.42),
    new THREE.Vector3(bendX * 0.72, H * 0.56, bendZ * 0.72 - 0.1),
    new THREE.Vector3(bendX * 0.9, H * 0.76, bendZ * 0.9 + 0.1),
    new THREE.Vector3(bendX * 1.0, H * 0.92, bendZ * 0.95),
    new THREE.Vector3(bendX * 1.02, H * 1.0, bendZ * 0.96),
  ];
  const radii = [r0 * 1.55, r0 * 1.08, r0 * 0.95, r0 * 0.82, r0 * 0.68, r0 * 0.46, r0 * 0.12];
  const trunk = smoothPath(trunkBase, radii, lod ? 1 : 2);
  const pineBark = (t: number): RGB => {
    const k = 0.8 + 0.2 * t;
    return [k * 1.0, k * 0.86, k * 0.74];
  };
  addTube(trunkB, trunk.points, trunk.radii, {
    radialSeg: lod ? 5 : 7,
    lump: 0.065,
    vScale: 3.0,
    colorFn: (t) => pineBark(t),
    seed,
    windFn: (t) => Math.pow(t, 1.75) * 0.42,
  });
  // 少量根部
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + rng.float(-0.3, 0.3);
    const len = rng.float(0.9, 1.5);
    const pts = [
      new THREE.Vector3(Math.cos(a) * r0 * 0.5, 0.25, Math.sin(a) * r0 * 0.5),
      new THREE.Vector3(Math.cos(a) * len * 0.6, 0.08, Math.sin(a) * len * 0.6),
      new THREE.Vector3(Math.cos(a) * len, -0.35, Math.sin(a) * len),
    ];
    const rr = smoothPath(pts, [r0 * 0.46, r0 * 0.26, 0.03], 1);
    addTube(trunkB, rr.points, rr.radii, { radialSeg: 4, lump: 0.08, vScale: 1.4, colorFn: () => [0.68, 0.6, 0.52], seed: seed + k });
  }

  // 下部枯枝桩
  if (!lod) {
    for (let k = 0; k < 5; k++) {
      const t = rng.float(0.24, 0.45);
      const idx = Math.floor(t * (trunk.points.length - 1));
      const base = trunk.points[idx].clone();
      const yaw = rng.float(0, Math.PI * 2);
      const len = rng.float(0.6, 1.35);
      const dir = new THREE.Vector3(Math.cos(yaw), rng.float(-0.35, -0.05), Math.sin(yaw)).normalize();
      const mid = base.clone().addScaledVector(dir, len * 0.55);
      const end = base.clone().addScaledVector(dir, len);
      end.y -= len * 0.18;
      const br = smoothPath([base, mid, end], [0.07, 0.05, 0.02], 1);
      addTube(trunkB, br.points, br.radii, { radialSeg: 4, colorFn: () => [0.7, 0.62, 0.55], capEnd: true, windFn: (t) => 0.2 + 0.3 * t });
    }
  }

  // 轮生枝层
  const tiers = lod ? 7 : 11;
  const perTier = lod ? 3 : 5;
  const maxL = 4.8;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const y = lerp(H * 0.34, H * 0.975, Math.pow(t, 0.92));
    const idx = clamp(Math.round(t * (trunk.points.length - 1)), 0, trunk.points.length - 2);
    const center = trunk.points[idx].clone();
    center.y = y;
    const profile = (0.98 - 0.9 * Math.pow(t, 0.95)) * (0.72 + 0.4 * smoothstep(0, 0.18, t));
    const Lbase = maxL * profile * (lod ? 1.14 : 1.0);
    const tierOffset = i * 0.97 + rng.float(0, 1.2);
    for (let j = 0; j < perTier; j++) {
      const yaw = tierOffset + (j / perTier) * Math.PI * 2 + rng.float(-0.24, 0.24);
      const L = Lbase * rng.float(0.82, 1.14);
      const W = L * (lod ? 0.95 : 0.84);
      const base = center.clone().addScaledVector(new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw)), r0 * 0.25);
      base.y += rng.float(-0.28, 0.28);
      const droop = (0.13 + rng.float(0, 0.12)) * (1 - t) - 0.09 * t;
      const roll = rng.float(-0.28, 0.28);
      const lum = clamp(0.68 + 0.25 * t + rng.float(-0.05, 0.07), 0.55, 1.05);
      addSprayCard(leafB, base, yaw, L, W, droop, roll, lum, 0.16, 0.78);
      if ((!lod && j % 2 === 0) || (lod && j === 0)) {
        addSprayCard(leafB, base.clone(), yaw + 0.04, L * 0.92, W * 0.84, droop * 0.92, roll + (j % 2 === 0 ? 0.82 : -0.82), lum * 0.9, 0.16, 0.72);
      }
    }
  }
  // 树顶新梢
  if (!lod) {
    const top = new THREE.Vector3(bendX * 1.02, H * 0.975, bendZ * 0.96);
    for (let k = 0; k < 3; k++) {
      const yaw = k * 2.1 + 0.4;
      addSprayCard(leafB, top, yaw, 1.1, 1.0, -0.75, 0.35 + k * 0.5, 0.92, 0.35, 0.9);
    }
  }

  return { trunk: trunkB.build(), canopy: leafB.build() };
}

// ---------------------------------------------------------------------------
// 杉树
// ---------------------------------------------------------------------------

function buildFir(seed: number, lod: 0 | 1): TreeAsset {
  const rng = new RNG(seed);
  const trunkB = new GeoBuilder();
  const leafB = new GeoBuilder();
  const H = 22.0;
  const r0 = 0.35;
  const bendX = rng.float(-0.5, 0.5);
  const bendZ = rng.float(-0.5, 0.5);
  const trunkBase = [
    new THREE.Vector3(0, -0.7, 0),
    new THREE.Vector3(bendX * 0.1, H * 0.18, bendZ * 0.1),
    new THREE.Vector3(bendX * 0.3, H * 0.4, bendZ * 0.3),
    new THREE.Vector3(bendX * 0.55, H * 0.62, bendZ * 0.55),
    new THREE.Vector3(bendX * 0.78, H * 0.82, bendZ * 0.78),
    new THREE.Vector3(bendX * 0.9, H * 0.96, bendZ * 0.9),
    new THREE.Vector3(bendX * 0.92, H * 1.0, bendZ * 0.92),
  ];
  const radii = [r0 * 1.5, r0 * 1.05, r0 * 0.9, r0 * 0.76, r0 * 0.6, r0 * 0.36, r0 * 0.08];
  const trunk = smoothPath(trunkBase, radii, lod ? 1 : 2);
  addTube(trunkB, trunk.points, trunk.radii, {
    radialSeg: lod ? 5 : 7,
    lump: 0.06,
    vScale: 2.8,
    colorFn: (t) => {
      const k = 0.72 + 0.16 * t;
      return [k * 0.9, k * 0.86, k * 0.8];
    },
    seed: seed + 1,
    windFn: (t) => Math.pow(t, 1.8) * 0.38,
  });
  // 根
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + rng.float(-0.3, 0.3);
    const len = rng.float(0.8, 1.3);
    const pts = [
      new THREE.Vector3(Math.cos(a) * r0 * 0.5, 0.2, Math.sin(a) * r0 * 0.5),
      new THREE.Vector3(Math.cos(a) * len, -0.35, Math.sin(a) * len),
    ];
    const rr = smoothPath([pts[0], pts[0].clone().lerp(pts[1], 0.5).setY(0.02), pts[1]], [r0 * 0.42, r0 * 0.24, 0.03], 1);
    addTube(trunkB, rr.points, rr.radii, { radialSeg: 4, lump: 0.08, vScale: 1.4, colorFn: () => [0.62, 0.58, 0.52], seed: seed + k });
  }

  const tiers = lod ? 8 : 15;
  const perTier = lod ? 3 : 6;
  const maxL = 4.2;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const y = lerp(H * 0.12, H * 0.975, t);
    const idx = clamp(Math.round(t * (trunk.points.length - 1)), 0, trunk.points.length - 2);
    const center = trunk.points[idx].clone();
    center.y = y;
    const profile = (0.45 + 0.55 * Math.min(1, t * 4.2)) * Math.pow(1 - t, 0.8);
    const Lbase = maxL * profile * (lod ? 1.18 : 1.0);
    const tierOffset = i * 1.31 + rng.float(0, 1.0);
    for (let j = 0; j < perTier; j++) {
      const yaw = tierOffset + (j / perTier) * Math.PI * 2 + rng.float(-0.2, 0.2);
      const L = Lbase * rng.float(0.84, 1.14);
      const W = L * (lod ? 0.88 : 0.7);
      const base = center.clone().addScaledVector(new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw)), r0 * 0.2);
      base.y += rng.float(-0.2, 0.2);
      const droop = (0.25 + rng.float(0, 0.1)) * (1 - t) - 0.24 * t;
      const roll = rng.float(-0.24, 0.24);
      const lum = clamp(0.6 + 0.26 * t + rng.float(-0.05, 0.07), 0.5, 1.02);
      addSprayCard(leafB, base, yaw, L, W, droop, roll, lum, 0.12, 0.7, [0.92, 1.0, 0.92]);
      if ((!lod && j % 2 === 0) || (lod && j === 0)) {
        addSprayCard(leafB, base.clone(), yaw - 0.03, L * 0.92, W * 0.86, droop * 0.92, roll + (j % 2 === 0 ? 0.8 : -0.8), lum * 0.88, 0.12, 0.65, [0.92, 1.0, 0.92]);
      }
    }
  }
  // 顶梢：向上收拢的几片针叶卡
  if (!lod) {
    const top = new THREE.Vector3(bendX * 0.92, H * 0.962, bendZ * 0.92);
    for (let k = 0; k < 4; k++) {
      addSprayCard(leafB, top, k * 1.57 + 0.3, 1.25, 0.85, -0.95, 0.4 + k * 0.45, 0.86, 0.3, 0.95, [0.92, 1.0, 0.92]);
    }
  }

  return { trunk: trunkB.build(), canopy: leafB.build() };
}

// ---------------------------------------------------------------------------
// 变体集合
// ---------------------------------------------------------------------------

const BROAD_CFGS: Record<'oak' | 'maple', BroadleafCfg[]> = {
  oak: [
    { kind: 'oak', height: 14.0, trunkRadius: 0.5, canopyRadius: 5.3, clusters: 11, cardsPerCluster: 13, cardSize: 2.05, spread: 1.0 },
    { kind: 'oak', height: 12.6, trunkRadius: 0.44, canopyRadius: 4.7, clusters: 10, cardsPerCluster: 12, cardSize: 1.9, spread: 0.9 },
  ],
  maple: [
    { kind: 'maple', height: 11.8, trunkRadius: 0.34, canopyRadius: 4.15, clusters: 10, cardsPerCluster: 11, cardSize: 1.68, spread: 0.95 },
    { kind: 'maple', height: 10.4, trunkRadius: 0.3, canopyRadius: 3.7, clusters: 9, cardsPerCluster: 11, cardSize: 1.58, spread: 0.85 },
  ],
};

export function createTreeVariants(): Record<TreeKind, TreeVariantDef[]> {
  const oak = BROAD_CFGS.oak.map((cfg, i) => {
    const seed = 101 + i * 113;
    return {
      kind: 'oak' as const,
      seed,
      near: buildBroadleaf(cfg, seed, 0),
      far: buildBroadleaf(cfg, seed, 1),
      trunkRadius: cfg.trunkRadius,
      height: cfg.height * 1.06,
      canopyRadius: cfg.canopyRadius,
    };
  });
  const maple = BROAD_CFGS.maple.map((cfg, i) => {
    const seed = 307 + i * 97;
    return {
      kind: 'maple' as const,
      seed,
      near: buildBroadleaf(cfg, seed, 0),
      far: buildBroadleaf(cfg, seed, 1),
      trunkRadius: cfg.trunkRadius,
      height: cfg.height * 1.06,
      canopyRadius: cfg.canopyRadius,
    };
  });
  const pineSeeds = [503, 617];
  const pine = pineSeeds.map((seed) => ({
    kind: 'pine' as const,
    seed,
    near: buildPine(seed, 0),
    far: buildPine(seed, 1),
    trunkRadius: 0.38,
    height: 19.8,
    canopyRadius: 4.3,
  }));
  const firSeeds = [701, 829];
  const fir = firSeeds.map((seed) => ({
    kind: 'fir' as const,
    seed,
    near: buildFir(seed, 0),
    far: buildFir(seed, 1),
    trunkRadius: 0.35,
    height: 22.1,
    canopyRadius: 3.9,
  }));
  return { oak, maple, pine, fir };
}

// ---------------------------------------------------------------------------
// 枯立木 / 树桩 / 倒木 / 枯枝
// ---------------------------------------------------------------------------

export function buildSnag(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const H = rng.float(6.5, 9.5);
  const r0 = rng.float(0.28, 0.4);
  const bendX = rng.float(-0.7, 0.7);
  const bendZ = rng.float(-0.7, 0.7);
  const pts = [
    new THREE.Vector3(0, -0.6, 0),
    new THREE.Vector3(bendX * 0.2, H * 0.25, bendZ * 0.2),
    new THREE.Vector3(bendX * 0.55 + 0.2, H * 0.55, bendZ * 0.55),
    new THREE.Vector3(bendX * 0.8, H * 0.82, bendZ * 0.8 - 0.15),
    new THREE.Vector3(bendX * 0.88, H, bendZ * 0.86),
  ];
  const tr = smoothPath(pts, [r0 * 1.5, r0 * 1.02, r0 * 0.86, r0 * 0.66, r0 * 0.46], 3);
  addTube(b, tr.points, tr.radii, {
    radialSeg: 7,
    lump: 0.09,
    vScale: 2.2,
    capEnd: true,
    colorFn: (t) => {
      const k = 0.72 + 0.2 * t;
      return [k * 0.96, k * 0.93, k * 0.88];
    },
    seed,
    windFn: (t) => Math.pow(t, 2.0) * 0.2,
  });
  const stubs = 2 + Math.floor(rng.float(0, 2));
  for (let k = 0; k < stubs; k++) {
    const t = rng.float(0.35, 0.82);
    const idx = clamp(Math.round(t * (tr.points.length - 1)), 1, tr.points.length - 2);
    const base = tr.points[idx].clone();
    const yaw = rng.float(0, Math.PI * 2);
    const len = rng.float(1.1, 2.3);
    const dir = new THREE.Vector3(Math.cos(yaw), rng.float(0.1, 0.45), Math.sin(yaw)).normalize();
    const mid = base.clone().addScaledVector(dir, len * 0.5);
    const end = base.clone().addScaledVector(dir, len);
    end.y += rng.float(-0.25, 0.35);
    const br = smoothPath([base, mid, end], [r0 * 0.36, r0 * 0.22, 0.03], 2);
    addTube(b, br.points, br.radii, { radialSeg: 5, lump: 0.08, colorFn: () => [0.72, 0.68, 0.62], capEnd: true, seed: seed + k });
  }
  return b.build();
}

export function buildStump(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const r0 = rng.float(0.55, 0.85);
  const H = rng.float(0.7, 1.35);
  const pts = [
    new THREE.Vector3(0, -0.5, 0),
    new THREE.Vector3(0, 0.1, 0),
    new THREE.Vector3(rng.float(-0.08, 0.08), H * 0.55, rng.float(-0.08, 0.08)),
    new THREE.Vector3(rng.float(-0.12, 0.12), H, rng.float(-0.12, 0.12)),
  ];
  const tr = smoothPath(pts, [r0 * 1.65, r0 * 1.06, r0 * 0.96, r0 * 0.86], 2);
  addTube(b, tr.points, tr.radii, {
    radialSeg: 9,
    lump: 0.1,
    vScale: 1.8,
    capEnd: true,
    colorFn: (t) => {
      const k = 0.78 + 0.14 * t;
      return [k, k * 0.96, k * 0.9];
    },
    seed,
  });
  for (let k = 0; k < 4; k++) {
    const a = (k / 4) * Math.PI * 2 + rng.float(-0.35, 0.35);
    const len = r0 * rng.float(1.5, 2.4);
    const p0 = new THREE.Vector3(Math.cos(a) * r0 * 0.6, 0.15, Math.sin(a) * r0 * 0.6);
    const p1 = new THREE.Vector3(Math.cos(a) * len * 0.6, 0.02, Math.sin(a) * len * 0.6);
    const p2 = new THREE.Vector3(Math.cos(a) * len, -0.4, Math.sin(a) * len);
    const rr = smoothPath([p0, p1, p2], [r0 * 0.45, r0 * 0.28, 0.04], 2);
    addTube(b, rr.points, rr.radii, { radialSeg: 5, lump: 0.1, vScale: 1.4, colorFn: () => [0.72, 0.68, 0.62], seed: seed + k });
  }
  return b.build();
}

export function buildLog(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const L = rng.float(5.5, 7.2);
  const r0 = rng.float(0.34, 0.48);
  const curve = rng.float(-0.5, 0.5);
  const pts = [
    new THREE.Vector3(-L * 0.5, 0.38, 0.1),
    new THREE.Vector3(-L * 0.2, 0.42, curve * 0.4),
    new THREE.Vector3(L * 0.12, 0.4, curve),
    new THREE.Vector3(L * 0.38, 0.34, curve * 0.3),
    new THREE.Vector3(L * 0.5, 0.3, -0.05),
  ];
  const tr = smoothPath(pts, [r0 * 0.86, r0 * 1.02, r0, r0 * 0.92, r0 * 0.78], 4);
  addTube(b, tr.points, tr.radii, {
    radialSeg: 9,
    lump: 0.08,
    vScale: 2.2,
    capStart: true,
    capEnd: true,
    colorFn: (t, ang) => {
      const upness = Math.sin(ang);
      const moss = smoothstep(0.05, 0.78, upness) * (0.38 + 0.34 * Math.sin(t * 13.0 + seed * 0.37));
      const base = 0.82 + 0.12 * Math.sin(t * 21.0 + ang * 2.0);
      const m = clamp(moss, 0, 0.72);
      return [lerp(base, 0.5, m), lerp(base * 0.95, 0.7, m), lerp(base * 0.88, 0.32, m)];
    },
    seed,
  });
  // 折断的枝桩
  for (let k = 0; k < 2; k++) {
    const t = rng.float(0.25, 0.75);
    const idx = clamp(Math.round(t * (tr.points.length - 1)), 1, tr.points.length - 2);
    const base = tr.points[idx].clone();
    const yaw = rng.float(0, Math.PI * 2);
    const len = rng.float(0.8, 1.6);
    const end = base.clone().add(new THREE.Vector3(Math.cos(yaw) * len * 0.7, len * 0.62, Math.sin(yaw) * len * 0.7));
    const mid = base.clone().lerp(end, 0.5);
    mid.y += 0.12;
    const br = smoothPath([base, mid, end], [r0 * 0.38, r0 * 0.26, 0.04], 2);
    addTube(b, br.points, br.radii, { radialSeg: 5, lump: 0.08, colorFn: () => [0.76, 0.74, 0.66], capEnd: true, seed: seed + k });
  }
  return b.build();
}

export function buildTwig(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const L = rng.float(1.1, 1.9);
  const pts = [
    new THREE.Vector3(-L * 0.5, 0.05, 0),
    new THREE.Vector3(-L * 0.1, 0.1, 0.08),
    new THREE.Vector3(L * 0.22, 0.07, -0.06),
    new THREE.Vector3(L * 0.5, 0.04, 0.12),
  ];
  const tr = smoothPath(pts, [0.04, 0.034, 0.026, 0.01], 2);
  addTube(b, tr.points, tr.radii, { radialSeg: 4, lump: 0.1, vScale: 1.2, colorFn: () => [0.62, 0.52, 0.4], capEnd: true, seed });
  for (let k = 0; k < 2; k++) {
    const idx = 2 + k * 2;
    const base = tr.points[Math.min(idx, tr.points.length - 1)].clone();
    const dir = new THREE.Vector3(rng.float(-0.4, 0.4), rng.float(0.15, 0.4), rng.float(0.5, 0.9)).normalize();
    const end = base.clone().addScaledVector(dir, L * 0.32);
    const br = smoothPath([base, base.clone().lerp(end, 0.5).add(new THREE.Vector3(0, 0.04, 0)), end], [0.02, 0.014, 0.006], 1);
    addTube(b, br.points, br.radii, { radialSeg: 3, colorFn: () => [0.6, 0.5, 0.38], seed: seed + k });
  }
  return b.build();
}

// ---------------------------------------------------------------------------
// 森林生态细节：根部苔藓丘、倒木蘑菇簇
// ---------------------------------------------------------------------------

const MOSS_V = new THREE.Vector3();

/** 低矮苔藓丘：由数块不规则圆润隆起组成，贴地放置，顶点色为苔藓绿；aWind 恒为 0（不随风摆动） */
export function buildMossClump(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const lobes = 4 + Math.floor(rng.float(0, 3));
  const seg = 8;
  const rings = 3;
  for (let k = 0; k < lobes; k++) {
    const a = rng.float(0, Math.PI * 2);
    const r = rng.float(0.02, 0.24);
    const cx = Math.cos(a) * r;
    const cz = Math.sin(a) * r;
    const rad = rng.float(0.16, 0.34);
    const h = rng.float(0.05, 0.13);
    const hue = rng.float(0.85, 1.12);
    const base = b.vertexCount;
    for (let ri = 0; ri <= rings; ri++) {
      const fr = ri / rings;
      const yy = Math.cos(fr * Math.PI * 0.5) * h;
      const rr = Math.sin((1 - fr) * Math.PI * 0.5) * rad + 0.004;
      for (let si = 0; si <= seg; si++) {
        const sa = (si / seg) * Math.PI * 2;
        const wob = 1 + 0.16 * Math.sin(sa * 3 + k * 1.7 + seed);
        const x = cx + Math.cos(sa) * rr * wob;
        const z = cz + Math.sin(sa) * rr * wob;
        const shade = 0.72 + 0.34 * fr;
        const col: [number, number, number] = [0.042 * hue * shade, 0.1 * hue * shade, 0.03 * hue * shade];
        MOSS_V.set(Math.cos(sa) * 0.6, 0.75, Math.sin(sa) * 0.6).normalize();
        b.pushVertex([x, yy - 0.008, z], MOSS_V, si / seg, fr, col, 0);
      }
    }
    const stride = seg + 1;
    for (let ri = 0; ri < rings; ri++) {
      for (let si = 0; si < seg; si++) {
        const p0 = base + ri * stride + si;
        const p1 = p0 + 1;
        const p2 = p0 + stride;
        const p3 = p2 + 1;
        b.idx.push(p0, p2, p1, p1, p2, p3);
      }
    }
  }
  return b.build();
}

/** 倒木 / 树根旁的蘑菇小簇：2~5 朵带菌柄与伞盖的小蘑菇，顶点色区分（奶白 / 橙红 / 棕褐） */
export function buildMushroomCluster(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const n = 2 + Math.floor(rng.float(0, 4));
  const palette: [number, number, number][] = [
    [0.62, 0.24, 0.12],
    [0.72, 0.42, 0.16],
    [0.78, 0.7, 0.52],
    [0.5, 0.16, 0.1],
  ];
  const capCol = palette[Math.floor(rng.float(0, palette.length)) % palette.length];
  const seg = 5;
  for (let k = 0; k < n; k++) {
    const a = rng.float(0, Math.PI * 2);
    const rr = k === 0 ? 0 : rng.float(0.05, 0.16);
    const cx = Math.cos(a) * rr;
    const cz = Math.sin(a) * rr;
    const h = rng.float(0.06, 0.13) * (k === 0 ? 1.15 : 0.9);
    const capR = rng.float(0.035, 0.07);
    const tiltX = rng.float(-0.35, 0.35);
    const tiltZ = rng.float(-0.35, 0.35);
    // 菌柄（略微倾斜）
    const stemCol: [number, number, number] = [0.56, 0.52, 0.42];
    const stemBase = b.vertexCount;
    for (let ri = 0; ri <= 1; ri++) {
      const rad = ri === 0 ? capR * 0.27 : capR * 0.19;
      const yy = ri === 0 ? 0 : h * 0.92;
      const ox = tiltX * h * 0.4 * ri;
      const oz = tiltZ * h * 0.4 * ri;
      for (let i = 0; i <= seg; i++) {
        const sa = (i / seg) * Math.PI * 2;
        MOSS_V.set(Math.cos(sa), 0.12, Math.sin(sa)).normalize();
        const sh = ri === 0 ? 0.78 : 1.0;
        b.pushVertex([cx + ox + Math.cos(sa) * rad, yy, cz + oz + Math.sin(sa) * rad], MOSS_V, i / seg, ri, [stemCol[0] * sh, stemCol[1] * sh, stemCol[2] * sh], 0);
      }
    }
    const st = seg + 1;
    for (let i = 0; i < seg; i++) b.idx.push(stemBase + i, stemBase + st + i, stemBase + i + 1, stemBase + i + 1, stemBase + st + i, stemBase + st + i + 1);
    // 伞盖：rim 环 + 伞顶，放射扇面；伞底用同色压暗的圆盘
    const topY = h + capR * 0.5;
    const cxT = cx + tiltX * h * 0.4 + tiltX * capR * 2.2;
    const czT = cz + tiltZ * h * 0.4 + tiltZ * capR * 2.2;
    const rimY = h * 0.9;
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2;
      const a1 = ((i + 1) / seg) * Math.PI * 2;
      const r0x = cx + tiltX * h * 0.4 + Math.cos(a0) * capR;
      const r0z = cz + tiltZ * h * 0.4 + Math.sin(a0) * capR;
      const r1x = cx + tiltX * h * 0.4 + Math.cos(a1) * capR;
      const r1z = cz + tiltZ * h * 0.4 + Math.sin(a1) * capR;
      const base = b.vertexCount;
      MOSS_V.set(Math.cos(a0) * 0.55, 0.8, Math.sin(a0) * 0.55).normalize();
      b.pushVertex([r0x, rimY, r0z], MOSS_V, 0, 0.3, [capCol[0] * 0.78, capCol[1] * 0.78, capCol[2] * 0.78], 0);
      MOSS_V.set(Math.cos(a1) * 0.55, 0.8, Math.sin(a1) * 0.55).normalize();
      b.pushVertex([r1x, rimY, r1z], MOSS_V, 1, 0.3, [capCol[0] * 0.78, capCol[1] * 0.78, capCol[2] * 0.78], 0);
      MOSS_V.set(tiltX, 1, tiltZ).normalize();
      b.pushVertex([cxT, topY, czT], MOSS_V, 0.5, 1, [Math.min(1, capCol[0] * 1.25 + 0.07), Math.min(1, capCol[1] * 1.25 + 0.07), Math.min(1, capCol[2] * 1.25 + 0.07)], 0);
      b.idx.push(base, base + 2, base + 1);
    }
    // 伞底（略暗）
    const underBase = b.vertexCount;
    b.pushVertex([cx + tiltX * h * 0.4, rimY + 0.004, cz + tiltZ * h * 0.4], MOSS_V.set(0, -1, 0), 0.5, 0.5, [capCol[0] * 0.5, capCol[1] * 0.5, capCol[2] * 0.5], 0);
    for (let i = 0; i <= seg; i++) {
      const sa = (i / seg) * Math.PI * 2;
      const sh = 0.55;
      b.pushVertex([cx + tiltX * h * 0.4 + Math.cos(sa) * capR * 0.92, rimY, cz + tiltZ * h * 0.4 + Math.sin(sa) * capR * 0.92], MOSS_V.set(0, -1, 0), 0.5 + Math.cos(sa) * 0.5, 0.5 + Math.sin(sa) * 0.5, [capCol[0] * sh, capCol[1] * sh, capCol[2] * sh], 0);
    }
    for (let i = 0; i < seg; i++) b.idx.push(underBase, underBase + 1 + i + 1, underBase + 1 + i);
  }
  return b.build();
}
