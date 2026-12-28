import * as THREE from 'three';
import { RNG, clamp, lerp } from '../core/noise';
import { biomeWeights } from '../world/config';
import { heightAt } from '../world/heightfield';
import { GeoBuilder, addTube, smoothPath, type RGB } from './geometry';
import { applyWind, type PlantMaterials } from './materials';
import type { AncientTreeHandle } from './ancient';

export interface VinesHandle {
  group: THREE.Group;
  count: number;
}

function addCreeperCard(
  b: GeoBuilder,
  top: THREE.Vector3,
  width: number,
  height: number,
  yaw: number,
  lum: number,
  rng: RNG,
  brightTip = 1.0,
) {
  const right = new THREE.Vector3(Math.cos(yaw), 0, Math.sin(yaw));
  const up = new THREE.Vector3(0, 1, 0);
  const origin = new THREE.Vector3(top.x, top.y - height * 0.5, top.z);
  const normalDir = new THREE.Vector3(right.z * 0.15, 0.95, -right.x * 0.15).normalize();
  const roll = rng.float(-0.12, 0.12);
  // 让卡片稍微绕法线倾斜，避免完全平行
  void roll;
  b.gridCard(
    origin,
    right,
    up,
    width,
    height,
    (u, v) => {
      const k = clamp(lum * (0.72 + 0.34 * v * brightTip), 0.4, 1.15);
      return [k * 0.97, k, k * 0.88];
    },
    (u, v) => 0.25 + 0.7 * (1 - v),
    { bulge: width * 0.14, segU: 2, segV: 2, normalDir, normalBlend: 0.72 },
  );
}

export function createVines(
  scene: THREE.Scene,
  mats: PlantMaterials,
  ancient: AncientTreeHandle,
  anchors: { x: number; y: number; z: number }[],
): VinesHandle {
  const group = new THREE.Group();
  group.name = 'vines';
  scene.add(group);
  const rng = new RNG(551133);
  const stemB = new GeoBuilder();
  const leafB = new GeoBuilder();
  let count = 0;

  const stemMat = new THREE.MeshStandardMaterial({
    vertexColors: true,
    roughness: 0.84,
    metalness: 0,
    color: 0xffffff,
    envMapIntensity: 0.25,
  });
  applyWind(stemMat, { amp: 0.32, flutter: 0.025, wave: true });

  const stemColor = (t: number, _a: number, p: THREE.Vector3): RGB => {
    const k = 0.82 + 0.18 * Math.sin(t * 17 + p.x * 0.4);
    return [k * 0.72, k * 0.82, k * 0.5];
  };

  const addHangingStrand = (top: THREE.Vector3, length: number, cardCount: number, yawCard: number) => {
    const pts: THREE.Vector3[] = [];
    const segs = 7;
    const swayA = rng.float(0, Math.PI * 2);
    const swayAmt = rng.float(0.2, 0.7);
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      pts.push(new THREE.Vector3(top.x + Math.sin(t * 2.4 + swayA) * swayAmt * t, top.y - length * t, top.z + Math.cos(t * 2.1 + swayA) * swayAmt * t));
    }
    const sp = smoothPath(pts, pts.map((_, i) => lerp(0.06, 0.022, i / segs)), 2);
    addTube(stemB, sp.points, sp.radii, {
      radialSeg: 5,
      lump: 0.06,
      uRepeat: 1,
      vScale: 1.2,
      colorFn: stemColor,
      windFn: (_t, p) => clamp((top.y - p.y) / Math.max(length, 1), 0, 1) * 0.9,
    });
    for (let c = 0; c < cardCount; c++) {
      const t = cardCount === 1 ? 0.5 : 0.15 + (c / (cardCount - 1)) * 0.72;
      const fi = clamp(t * (sp.points.length - 1), 0, sp.points.length - 1);
      const i0 = Math.floor(fi);
      const pt = sp.points[i0].clone().lerp(sp.points[Math.min(i0 + 1, sp.points.length - 1)], fi - i0);
      const ph = Math.min(rng.float(1.7, 2.6), Math.max(0.8, pt.y - heightAt(pt.x, pt.z) - 1.2));
      const pw = rng.float(1.25, 1.85);
      addCreeperCard(leafB, pt, pw, ph, yawCard + rng.float(-0.7, 0.7), rng.float(0.68, 1.0), rng);
    }
    count++;
  };

  // ---------------------------------------------------------------------
  // 1. 原始丛林：树冠之间的悬垂藤蔓与吊挂藤帘
  // ---------------------------------------------------------------------
  const jungleAnchors = anchors.filter((a) => {
    const w = biomeWeights(a.x, a.z);
    return w.jungle > 0.28 || w.deep > 0.3;
  });
  const used = new Map<number, number>();
  let catenaryCount = 0;
  let attempts = 0;
  while (catenaryCount < 34 && attempts < 900 && jungleAnchors.length > 4) {
    attempts++;
    const i = rng.int(0, jungleAnchors.length - 1);
    const A = jungleAnchors[i];
    // 寻找附近合适的另一棵树
    let bestJ = -1;
    let bestScore = 1e9;
    for (let k = 0; k < 10; k++) {
      const j = rng.int(0, jungleAnchors.length - 1);
      if (j === i) continue;
      const B = jungleAnchors[j];
      const d = Math.hypot(A.x - B.x, A.y - B.y, A.z - B.z);
      if (d < 6.5 || d > 16) continue;
      if ((used.get(i) ?? 0) > 3 || (used.get(j) ?? 0) > 3) continue;
      if (d < bestScore) {
        bestScore = d;
        bestJ = j;
      }
    }
    if (bestJ < 0) continue;
    const B = jungleAnchors[bestJ];
    const dist = Math.hypot(A.x - B.x, A.z - B.z);
    const sag = dist * rng.float(0.16, 0.28);
    const a = new THREE.Vector3(A.x, A.y, A.z);
    const b = new THREE.Vector3(B.x, B.y, B.z);
    const p1 = a.clone().lerp(b, 0.3);
    p1.y -= sag * 0.72 + rng.float(-0.4, 0.4);
    p1.x += rng.float(-0.5, 0.5);
    const p2 = a.clone().lerp(b, 0.58);
    p2.y -= sag + rng.float(-0.4, 0.4);
    p2.z += rng.float(-0.5, 0.5);
    const p3 = a.clone().lerp(b, 0.84);
    p3.y -= sag * 0.66;
    const curve = smoothPath([a, p1, p2, p3, b], [0.055, 0.05, 0.048, 0.05, 0.055], 4);
    addTube(stemB, curve.points, curve.radii, {
      radialSeg: 5,
      lump: 0.05,
      uRepeat: 1,
      vScale: 1.2,
      colorFn: stemColor,
      windFn: (t) => Math.sin(t * Math.PI) * 0.7,
    });
    // 沿藤蔓挂几张垂叶卡
    const cards = rng.int(3, 5);
    for (let c = 0; c < cards; c++) {
      const t = 0.18 + (c / Math.max(1, cards - 1)) * 0.64 + rng.float(-0.04, 0.04);
      const fi = clamp(t * (curve.points.length - 1), 0, curve.points.length - 1);
      const i0 = Math.floor(fi);
      const pt = curve.points[i0].clone().lerp(curve.points[Math.min(i0 + 1, curve.points.length - 1)], fi - i0);
      const ground = heightAt(pt.x, pt.z) + 0.8;
      const ph = Math.min(rng.float(1.6, 2.5), pt.y - ground);
      if (ph < 0.8) continue;
      addCreeperCard(leafB, pt, rng.float(1.15, 1.75), ph, rng.float(0, Math.PI), rng.float(0.66, 0.98), rng);
    }
    used.set(i, (used.get(i) ?? 0) + 1);
    used.set(bestJ, (used.get(bestJ) ?? 0) + 1);
    catenaryCount++;
    count++;
  }

  // 深林与丛林中从树冠垂下的长藤帘
  for (let k = 0; k < 26 && jungleAnchors.length > 0; k++) {
    const A = jungleAnchors[rng.int(0, jungleAnchors.length - 1)];
    const top = new THREE.Vector3(A.x + rng.float(-2.4, 2.4), A.y + rng.float(-1.6, 0.8), A.z + rng.float(-2.4, 2.4));
    const ground = heightAt(top.x, top.z);
    const len = Math.min(rng.float(6, 11.5), top.y - ground - 1.8);
    if (len < 3) continue;
    addHangingStrand(top, len, rng.int(2, 4), rng.float(0, Math.PI));
  }

  // ---------------------------------------------------------------------
  // 2. 古树：从巨大枝干垂下的藤帘
  // ---------------------------------------------------------------------
  const base = ancient.group.position;
  const cy = ancient.canopyCenter.y;
  for (let k = 0; k < 26; k++) {
    const a = rng.float(0, Math.PI * 2);
    const rr = rng.float(9, 24);
    const tx = base.x + Math.cos(a) * rr;
    const tz = base.z + Math.sin(a) * rr;
    const topY = cy - rng.float(2.5, 9.5);
    const ground = heightAt(tx, tz);
    // 树冠边缘低处的枝条高度随半径衰减
    const edgeLift = (1 - clamp((rr - 7) / 24, 0, 1)) * 5.0;
    const top = new THREE.Vector3(tx, Math.max(ground + 7.5, topY - 5 + edgeLift), tz);
    const len = Math.min(rng.float(6.5, 13.5), top.y - ground - 2.2);
    if (len < 3.5) continue;
    addHangingStrand(top, len, rng.int(3, 5), rng.float(0, Math.PI));
  }
  // 古树树洞旁垂下的短藤，入口处更有秘境感
  const hollow = ancient.hollowWorld;
  for (let k = 0; k < 5; k++) {
    const top = new THREE.Vector3(hollow.x + rng.float(-5, 5), hollow.y + rng.float(5.0, 6.8), hollow.z + rng.float(-0.8, 1.8));
    addHangingStrand(top, rng.float(2.2, 3.4), 1, rng.float(-0.4, 0.4));
  }

  const stemMesh = new THREE.Mesh(stemB.build(), stemMat);
  stemMesh.name = 'vine-stems';
  stemMesh.castShadow = false;
  stemMesh.receiveShadow = true;
  stemMesh.layers.set(2);
  group.add(stemMesh);

  const leafMesh = new THREE.Mesh(leafB.build(), mats.creeper);
  leafMesh.name = 'vine-leaves';
  leafMesh.castShadow = true;
  leafMesh.receiveShadow = true;
  leafMesh.layers.set(2);
  group.add(leafMesh);

  return { group, count };
}
