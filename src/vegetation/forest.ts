import * as THREE from 'three';
import { RNG, clamp, fbm, lerp, smoothstep } from '../core/noise';
import { ANCIENT_TREE_POS, POOL, WORLD, biomeWeights, cliffLineZ, poolMetric, river } from '../world/config';
import { heightAt, streamCenterX } from '../world/heightfield';
import type { ColliderGrid } from '../player/colliders';
import { createFarFoliageMaterials, type PlantMaterials } from './materials';
import {
  buildLog,
  buildMossClump,
  buildMushroomCluster,
  buildSnag,
  buildStump,
  buildTwig,
  createTreeVariants,
  type TreeKind,
  type TreeVariantDef,
} from './trees';
import { buildFernGeo } from './undergrowth';
import { createAncientTree, type AncientTreeHandle } from './ancient';
import { LOD_EXTRA_LAYER, type StreamingSystem } from '../world/streaming';
import { buildTreeImpostorAtlas } from '../world/impostor';

interface Placement {
  matrix: THREE.Matrix4;
  color: [number, number, number];
  trunkColor: [number, number, number];
  x: number;
  z: number;
}

export interface ForestSystem {
  group: THREE.Group;
  ancient: AncientTreeHandle;
  treeCount: number;
  snagCount: number;
  stumpCount: number;
  logCount: number;
  /** 生态细节数量：树干旁蕨类 / 树根苔藓 / 倒木苔藓 / 倒木蘑菇 */
  decoCounts: { trunkFerns: number; rootMoss: number; logMoss: number; mushrooms: number };
  /** 若干生态细节采样点（调试 / 截图定位用） */
  decoSamples: { kind: 'mushroom' | 'logMoss' | 'rootMoss' | 'trunkFern'; x: number; y: number; z: number }[];
  /** 可悬挂藤蔓的树冠锚点（世界坐标） */
  anchors: { x: number; y: number; z: number }[];
  update(cameraPos: THREE.Vector3, elapsed: number): void;
}

function slopeAt(x: number, z: number): number {
  const e = 1.4;
  const hx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
  const hz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
  return Math.hypot(hx, hz);
}

class SpacingGrid {
  private cell = 4.5;
  private map = new Map<number, [number, number][]>();
  private key(cx: number, cz: number) {
    return (cx + 1000) * 4096 + (cz + 1000);
  }
  canPlace(x: number, z: number, minDist: number): boolean {
    const cx = Math.floor(x / this.cell);
    const cz = Math.floor(z / this.cell);
    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const arr = this.map.get(this.key(cx + dx, cz + dz));
        if (!arr) continue;
        for (const p of arr) {
          if ((p[0] - x) ** 2 + (p[1] - z) ** 2 < minDist * minDist) return false;
        }
      }
    }
    return true;
  }
  add(x: number, z: number) {
    const cx = Math.floor(x / this.cell);
    const cz = Math.floor(z / this.cell);
    const k = this.key(cx, cz);
    let arr = this.map.get(k);
    if (!arr) {
      arr = [];
      this.map.set(k, arr);
    }
    arr.push([x, z]);
  }
}

const MAPLE_PALETTES: { c: [number, number, number]; w: number }[] = [
  { c: [0.55, 0.72, 0.24], w: 0.34 },
  { c: [0.66, 0.77, 0.28], w: 0.2 },
  { c: [0.86, 0.66, 0.2], w: 0.16 },
  { c: [0.92, 0.5, 0.11], w: 0.12 },
  { c: [0.84, 0.34, 0.08], w: 0.09 },
  { c: [0.66, 0.17, 0.08], w: 0.06 },
  { c: [0.74, 0.6, 0.2], w: 0.03 },
];

function pickMapleColor(rng: RNG, jungleW: number, meadowW: number): [number, number, number] {
  // 丛林中枫树以常绿 / 黄绿为主；草甸与深林混入更多秋色
  let r = rng.float(0, 1);
  let chosen = MAPLE_PALETTES[0].c;
  const autumnBias = 1 - clamp(jungleW * 0.9 + meadowW * 0.35, 0, 0.92);
  const greenBias = clamp(jungleW * 0.85 + 0.28, 0, 0.95);
  // 前两个是绿色，其余是秋色
  let acc = 0;
  const greens = [MAPLE_PALETTES[0], MAPLE_PALETTES[1]];
  const warms = MAPLE_PALETTES.slice(2);
  const gTotal = greens.reduce((s, p) => s + p.w, 0);
  const wTotal = warms.reduce((s, p) => s + p.w, 0);
  const pickFrom = (arr: typeof MAPLE_PALETTES) => {
    const tot = arr.reduce((s, p) => s + p.w, 0);
    let v = rng.float(0, tot);
    for (const p of arr) {
      v -= p.w;
      if (v <= 0) return p.c;
    }
    return arr[arr.length - 1].c;
  };
  void acc;
  void r;
  void wTotal;
  void gTotal;
  void autumnBias;
  if (rng.chance(greenBias)) chosen = pickFrom(greens);
  else chosen = pickFrom(warms);
  const l = rng.float(0.88, 1.1);
  return [clamp(chosen[0] * l, 0, 1.3), clamp(chosen[1] * l, 0, 1.3), clamp(chosen[2] * l, 0, 1.3)];
}

export function createForest(scene: THREE.Scene, renderer: THREE.WebGLRenderer, mats: PlantMaterials, tex: import('./textures').TextureSet, colliders: ColliderGrid, streaming: StreamingSystem): ForestSystem {
  const group = new THREE.Group();
  group.name = 'forest-trees';
  scene.add(group);

  const ancient = createAncientTree(mats, colliders);
  scene.add(ancient.group);

  const variants = createTreeVariants();
  const canopyMats: Record<TreeKind, THREE.Material> = {
    oak: mats.oakLeaf,
    maple: mats.mapleLeaf,
    pine: mats.pineLeaf,
    fir: mats.firLeaf,
  };
  const farCanopyMats = createFarFoliageMaterials(tex);
  // 启动时把 8 个树种变体渲染为 Impostor 图集，供 LOD2 远景森林使用
  const impostorAtlas = buildTreeImpostorAtlas(renderer, variants, mats);
  streaming.setImpostorAtlas(impostorAtlas);
  streaming.setLod2Material(mats.lod2);

  const rng = new RNG(424242);
  const spacing = new SpacingGrid();
  const groups = new Map<string, Placement[]>();
  // 占位：巨型古树周围已被占用
  spacing.add(ANCIENT_TREE_POS.x, ANCIENT_TREE_POS.z);

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const anchors: { x: number; y: number; z: number }[] = [];
  const makeDecoMatrix = (px: number, py: number, pz: number, sx: number, sy: number, sz: number, yaw: number): THREE.Matrix4 => {
    dummy.position.set(px, py, pz);
    dummy.rotation.set(0, yaw, 0, 'YXZ');
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };

  const addPlacement = (
    kind: TreeKind,
    variantIdx: number,
    x: number,
    z: number,
    scaleXZ: number,
    scaleY: number,
    yaw: number,
    canopyColor: [number, number, number],
    trunkColor: [number, number, number],
    sink = 0.1,
  ) => {
    const y = heightAt(x, z) - sink;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(scaleXZ, scaleY, scaleXZ);
    dummy.updateMatrix();
    const key = `${kind}:${variantIdx}`;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push({ matrix: dummy.matrix.clone(), color: canopyColor, trunkColor, x, z });
  };

  // ---------------------------------------------------------------------
  // 随机树木散布
  // ---------------------------------------------------------------------
  const spawnR = Math.hypot(WORLD.spawn.x - ANCIENT_TREE_POS.x, WORLD.spawn.z - ANCIENT_TREE_POS.z);
  void spawnR;
  let attempts = 0;
  let treeCount = 0;
  const MAX_TREES = 720;

  const scatterTree = (x: number, z: number, forceConifer = false): boolean => {
    const r = Math.hypot(x, z);
    if (r > 250) return false;
    const w = biomeWeights(x, z);
    const info = river.query(x, z);
    const edge = info.halfWidth * 1.05;
    if (info.dist < edge + 1.9) return false;
    const pm = poolMetric(x, z);
    if (pm.r < pm.edge + 3.6) return false;
    if (z < -146 && Math.abs(x - streamCenterX(z)) < 7.2) return false;
    const dAncient = Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z);
    if (dAncient < 15.5) return false;
    const dSpawn = Math.hypot(x - WORLD.spawn.x, z - WORLD.spawn.z);
    if (dSpawn < 7.5) return false;
    // 山谷岩洞前的观景空地
    if (Math.hypot(x + 119, z + 43) < 12) return false;
    // 崖壁与陡坡
    const czLine = cliffLineZ(x);
    if (z > czLine - 1 && z < czLine + 10.5) return false;
    const slope = slopeAt(x, z);
    if (slope > (r > 200 ? 2.1 : 1.2)) return false;

    const nearRiver = info.dist < edge + 22 ? 1 - smoothstep(edge + 2, edge + 22, info.dist) : 0;
    // 生态密度
    let density =
      w.meadow * 0.07 +
      w.deep * 0.86 +
      w.jungle * 0.6 +
      w.ancient * 0.46 +
      w.valley * 0.34 +
      w.falls * 0.24 +
      nearRiver * 0.3;
    if (r > 196) density = Math.max(density, 0.78);
    density *= 0.58 + 0.72 * fbm(x * 0.03 + 3.7, z * 0.03 - 6.1, 2, 911);
    density *= 0.3 + 0.7 * smoothstep(15, 42, dAncient);
    if (dSpawn < 18) density *= 0.35;
    density = clamp(density, 0, 0.96);
    if (rng.float(0, 1) > density) return false;

    // 选择树种
    const outerBoost = r > 196 ? 0.46 : 0;
    const scores: Record<TreeKind, number> = {
      oak:
        0.12 +
        w.meadow * 0.22 +
        w.deep * 0.23 +
        w.jungle * 0.58 +
        w.ancient * 0.6 +
        w.valley * 0.2 +
        w.falls * 0.3 +
        nearRiver * 0.3,
      maple:
        0.08 +
        w.meadow * 0.15 +
        w.deep * 0.16 +
        w.jungle * 0.4 +
        w.ancient * 0.26 +
        w.valley * 0.14 +
        w.falls * 0.24 +
        nearRiver * 0.2,
      pine:
        0.07 +
        w.meadow * 0.025 +
        w.deep * 0.3 +
        w.jungle * 0.015 +
        w.ancient * 0.1 +
        w.valley * 0.27 +
        w.falls * 0.15 +
        outerBoost +
        nearRiver * 0.025,
      fir:
        0.06 +
        w.meadow * 0.012 +
        w.deep * 0.33 +
        w.jungle * 0.01 +
        w.ancient * 0.05 +
        w.valley * 0.23 +
        w.falls * 0.15 +
        outerBoost +
        nearRiver * 0.02,
    };
    if (forceConifer) {
      scores.oak *= 0.1;
      scores.maple *= 0.05;
      scores.pine = (scores.pine + scores.fir) * 0.52;
      scores.fir = scores.pine * 0.96;
    }
    let total = scores.oak + scores.maple + scores.pine + scores.fir;
    let pick = rng.float(0, total);
    let kind: TreeKind = 'oak';
    for (const k of ['oak', 'maple', 'pine', 'fir'] as TreeKind[]) {
      pick -= scores[k];
      if (pick <= 0) {
        kind = k;
        break;
      }
    }
    const minDist = kind === 'pine' || kind === 'fir' ? 3.4 : 4.1;
    if (!spacing.canPlace(x, z, minDist)) return false;

    const isBroad = kind === 'oak' || kind === 'maple';
    let biomeScale = 0.9;
    if (isBroad) {
      biomeScale =
        0.9 +
        w.meadow * 0.16 +
        w.deep * 0.14 +
        w.jungle * 0.36 +
        w.ancient * 0.22 +
        w.valley * 0.02 -
        w.falls * 0.03;
    } else {
      biomeScale = 0.88 + w.deep * 0.28 + w.valley * 0.08 + w.ancient * 0.12 + w.jungle * 0.08 + w.falls * 0.06;
    }
    if (r > 200) biomeScale += 0.1;
    const scale = biomeScale * rng.float(0.82, 1.16);
    const scaleXZ = scale * rng.float(0.86, 1.12);
    const scaleY = scale * rng.float(0.9, 1.1);
    const variantIdx = rng.int(0, 1);
    const v: TreeVariantDef = variants[kind][variantIdx];
    const yaw = rng.float(0, Math.PI * 2);

    // 颜色
    let canopy: [number, number, number];
    let trunk: [number, number, number];
    const tl = rng.float(0.86, 1.06);
    if (kind === 'oak') {
      const l = rng.float(0.84, 1.08);
      const warm = rng.float(-0.05, 0.07) + w.meadow * 0.06 - w.jungle * 0.04;
      const deep = 1 - w.jungle * 0.16;
      canopy = [clamp(l * deep * (0.97 + warm), 0, 1.25), clamp(l * deep, 0, 1.25), clamp(l * deep * (0.86 - warm * 0.7 + w.jungle * 0.08), 0, 1.25)];
      trunk = [tl * 1.0, tl * 0.95, tl * 0.86];
    } else if (kind === 'maple') {
      canopy = pickMapleColor(rng, w.jungle, w.meadow);
      trunk = [tl * 1.04, tl * 0.98, tl * 0.9];
    } else if (kind === 'pine') {
      const l = rng.float(0.82, 1.02);
      canopy = [l * 0.94, l, l * (0.86 + rng.float(-0.03, 0.04))];
      trunk = [tl * 1.0, tl * 0.83, tl * 0.72];
    } else {
      const l = rng.float(0.74, 0.95);
      canopy = [l * 0.86, l, l * 0.95];
      trunk = [tl * 0.84, tl * 0.8, tl * 0.74];
    }

    addPlacement(kind, variantIdx, x, z, scaleXZ, scaleY, yaw, canopy, trunk);
    spacing.add(x, z);
    if (isBroad && r < 220 && (w.jungle > 0.25 || w.deep > 0.25 || w.ancient > 0.3) && rng.chance(0.55)) {
      anchors.push({ x, y: heightAt(x, z) + v.height * scaleY * 0.72, z });
    }
    treeCount++;
    // 碰撞（可活动范围内的树）
    if (r < 219) {
      const cr = v.trunkRadius * scaleXZ + 0.28;
      colliders.addCircle(x, z, cr);
    }
    return true;
  };

  // 主散布循环（偏向各个生态区域均匀采样，然后随机取点）
  while (attempts < 26000 && treeCount < MAX_TREES) {
    attempts++;
    // 70% 全图均匀，30% 侧重深林 / 丛林 / 山谷
    let x: number;
    let z: number;
    if (rng.chance(0.72)) {
      x = rng.float(-250, 250);
      z = rng.float(-250, 250);
    } else {
      const pick = rng.float(0, 1);
      let c;
      if (pick < 0.3) c = { x: 66, z: -62, r: 95 };
      else if (pick < 0.56) c = { x: 112, z: 34, r: 78 };
      else if (pick < 0.78) c = { x: -118, z: -45, r: 100 };
      else if (pick < 0.92) c = { x: -102, z: 30, r: 55 };
      else c = { x: 10, z: 140, r: 105 };
      const a = rng.float(0, Math.PI * 2);
      const rr = Math.sqrt(rng.float(0, 1)) * c.r;
      x = c.x + Math.cos(a) * rr;
      z = c.z + Math.sin(a) * rr;
    }
    scatterTree(x, z);
  }
  // 外围针叶林带（增强远景树冠轮廓）
  let outerAttempts = 0;
  while (outerAttempts < 3400 && treeCount < MAX_TREES + 300) {
    outerAttempts++;
    const a = rng.float(0, Math.PI * 2);
    const rr = rng.float(198, 252);
    const x = Math.cos(a) * rr;
    const z = Math.sin(a) * rr;
    if (Math.hypot(x, z) > 252) continue;
    if (z < 0 && Math.abs(x - streamCenterX(z)) < 10 && z > -250) continue;
    if (rng.chance(0.35)) scatterTree(x, z, true);
  }

  // ---------------------------------------------------------------------
  // 将全部树木注册进统一流式加载系统（LOD0 近景高模 / LOD1 远景简化 / LOD2 轮廓）
  // ---------------------------------------------------------------------
  const tmpCol = new THREE.Color();
  const nearCast = { layer: 0, castShadow: true, receiveShadow: true };
  const farOpts = { layer: 0, castShadow: false, receiveShadow: true };

  // ---- 森林生态细节收集器：树干旁蕨类、树根苔藓、倒木苔藓与蘑菇（LOD0 近景层） ----
  const decoOpts = { layer: LOD_EXTRA_LAYER, castShadow: false, receiveShadow: true };
  const trunkFernCol = streaming.registerCollector(0, 'trunk-ferns', buildFernGeo(173, 8, 0.58, 0.9, 0.86), mats.fern, decoOpts);
  const mossMat = new THREE.MeshLambertMaterial({ vertexColors: true, color: 0xffffff });
  mossMat.name = 'deco-moss';
  const rootMossCol = streaming.registerCollector(0, 'root-moss', buildMossClump(211), mossMat, decoOpts);
  const logMossCol = streaming.registerCollector(0, 'log-moss', buildMossClump(223), mossMat, decoOpts);
  const mushroomMat = new THREE.MeshLambertMaterial({ vertexColors: true, color: 0xffffff });
  mushroomMat.name = 'deco-mushroom';
  const mushroomCol = streaming.registerCollector(0, 'log-mushrooms', buildMushroomCluster(227), mushroomMat, decoOpts);
  const decoCounts = { trunkFerns: 0, rootMoss: 0, logMoss: 0, mushrooms: 0 };
  const decoSamples: { kind: 'mushroom' | 'logMoss' | 'rootMoss' | 'trunkFern'; x: number; y: number; z: number }[] = [];
  const decoColor = new THREE.Color();
  const TAU = Math.PI * 2;

  for (const [key, all] of groups) {
    const [kind, vStr] = key.split(':');
    const vi = Number(vStr);
    const kindT = kind as TreeKind;
    const def = variants[kindT][vi];
    const nearTrunk = streaming.registerCollector(0, `${kind}-${vi}-trunk`, def.near.trunk, mats.bark, nearCast);
    const nearCanopy = streaming.registerCollector(0, `${kind}-${vi}-canopy`, def.near.canopy, canopyMats[kindT], nearCast);
    const farTrunk = streaming.registerCollector(1, `${kind}-${vi}-trunk`, def.far.trunk, mats.barkFar, farOpts);
    const farCanopy = streaming.registerCollector(1, `${kind}-${vi}-canopy`, def.far.canopy, farCanopyMats[kindT], farOpts);
    for (const p of all) {
      const e = p.matrix.elements;
      const x = e[12], y = e[13], z = e[14];
      const tc = tmpCol.setRGB(p.trunkColor[0], p.trunkColor[1], p.trunkColor[2]).clone();
      const cc = tmpCol.setRGB(p.color[0], p.color[1], p.color[2]).clone();
      nearTrunk.add(x, z, p.matrix, tc);
      nearCanopy.add(x, z, p.matrix, cc);
      farTrunk.add(x, z, p.matrix, tc);
      farCanopy.add(x, z, p.matrix, cc);
      const yaw = Math.atan2(e[8], e[10]);
      const sx = Math.hypot(e[0], e[1], e[2]);
      const sy = Math.hypot(e[4], e[5], e[6]);
      streaming.addLod2Tree(kindT, vi, x, y, z, yaw, sx, sy, def.height, def.canopyRadius, def.trunkRadius, p.color);

      // ---- 近景生态细节：树根苔藓 + 树干旁蕨类（只作用于可活动半径内的树） ----
      if (Math.hypot(x, z) < 216) {
        const w = biomeWeights(x, z);
        const trR = def.trunkRadius * sx;
        const czl = cliffLineZ(x);
        const onCliff = z > czl - 0.5 && z < czl + 10.2;
        // 树根苔藓
        if (rng.chance(0.6)) {
          const n = rng.chance(0.35) ? 2 : 1;
          for (let k = 0; k < n; k++) {
            const ang = rng.float(0, Math.PI * 2);
            const rr = trR + rng.float(0.12, 0.72);
            const mx = x + Math.cos(ang) * rr;
            const mz = z + Math.sin(ang) * rr;
            const rq = river.query(mx, mz);
            if (rq.dist < rq.halfWidth * 1.05 + 0.35) continue;
            const pm = poolMetric(mx, mz);
            if (pm.r < pm.edge + 0.8) continue;
            if (mz < -146 && mz > -250 && Math.abs(mx - streamCenterX(mz)) < 6.0) continue;
            const cz2 = cliffLineZ(mx);
            if (mz > cz2 - 0.5 && mz < cz2 + 10.2) continue;
            const ms = rng.float(0.55, 1.15) * (0.8 + def.trunkRadius * 0.8);
            const mm = makeDecoMatrix(mx, heightAt(mx, mz) - 0.01, mz, ms, ms * rng.float(0.55, 1.0), ms, rng.float(0, TAU));
            const g = rng.float(0.62, 0.96);
            decoColor.setRGB(g * 0.9, g, g * 0.84);
            rootMossCol.add(mx, mz, mm, decoColor);
            decoCounts.rootMoss++;
            if (decoCounts.rootMoss % 31 === 0 && decoSamples.filter((q) => q.kind === 'rootMoss').length < 4) decoSamples.push({ kind: 'rootMoss', x: mx, y: heightAt(mx, mz), z: mz });
          }
        }
        // 树干旁蕨类：深林 / 丛林 / 古树 / 瀑布周边概率更高
        const fernProb = clamp(0.24 + w.deep * 0.32 + w.jungle * 0.42 + w.ancient * 0.3 + w.falls * 0.24 - w.meadow * 0.16, 0.08, 0.86);
        if (!onCliff && rng.chance(fernProb)) {
          const n = 1 + (rng.chance(0.45) ? 1 : 0) + (rng.chance(0.16) ? 1 : 0);
          for (let k = 0; k < n; k++) {
            const ang = rng.float(0, Math.PI * 2);
            const rr = trR + rng.float(0.55, 1.95);
            const fx = x + Math.cos(ang) * rr;
            const fz = z + Math.sin(ang) * rr;
            const rq = river.query(fx, fz);
            if (rq.dist < rq.halfWidth * 1.05 + 0.5) continue;
            const pm = poolMetric(fx, fz);
            if (pm.r < pm.edge + 1.0) continue;
            if (fz < -146 && fz > -250 && Math.abs(fx - streamCenterX(fz)) < 6.2) continue;
            const cz2 = cliffLineZ(fx);
            if (fz > cz2 - 0.5 && fz < cz2 + 10.2) continue;
            const fs = rng.float(0.55, 1.02);
            const fm = makeDecoMatrix(fx, heightAt(fx, fz) - 0.03, fz, fs, fs * rng.float(0.85, 1.15), fs, rng.float(0, TAU));
            const g = rng.float(0.82, 1.12);
            decoColor.setRGB(g * 0.95, g, g * 0.86);
            trunkFernCol.add(fx, fz, fm, decoColor);
            decoCounts.trunkFerns++;
            if (decoCounts.trunkFerns % 29 === 0 && decoSamples.filter((q) => q.kind === 'trunkFern').length < 4) decoSamples.push({ kind: 'trunkFern', x: fx, y: heightAt(fx, fz), z: fz });
          }
        }
      }
    }
  }

  /** 把枯木等物件注册进流式系统 */
  const registerDeadwood = (geo: THREE.BufferGeometry, items: { matrix: THREE.Matrix4; color: THREE.Color }[], castShadow: boolean, lod1 = true) => {
    if (!items.length) return;
    // 注意：StreamingSystem 的收集器按「名称 + 材质」去重，不同几何体必须使用不同的收集器名称，
    // 否则枯立木 / 树桩 / 倒木 / 枯枝会共用第一个注册的几何体（倒木会被画成直立的枯立木）
    const tag = `deadwood-${geo.uuid.slice(0, 8)}`;
    const c0 = streaming.registerCollector(0, tag, geo, mats.bark, { layer: 0, castShadow, receiveShadow: true });
    const c1 = lod1 ? streaming.registerCollector(1, tag, geo, mats.barkFar, { layer: 0, castShadow: false, receiveShadow: true }) : null;
    for (const it of items) {
      const e = it.matrix.elements;
      c0.add(e[12], e[14], it.matrix, it.color);
      if (c1) c1.add(e[12], e[14], it.matrix, it.color);
    }
  };

  // 统计信息
  let snagCount = 0;
  let stumpCount = 0;
  let logCount = 0;
  const dummyMatrix = new THREE.Matrix4();
  const dummyQuat = new THREE.Quaternion();
  const dummyPos = new THREE.Vector3();
  const dummyScale = new THREE.Vector3();
  const canPlaceDead = (x: number, z: number, minDist: number, allowNearWater = 2.4): boolean => {
    if (Math.hypot(x, z) > 232) return false;
    const info = river.query(x, z);
    if (info.dist < info.halfWidth * 1.05 + allowNearWater) return false;
    const pm = poolMetric(x, z);
    if (pm.r < pm.edge + 3.0) return false;
    if (z < -146 && Math.abs(x - streamCenterX(z)) < 6.5) return false;
    if (Math.hypot(x - WORLD.spawn.x, z - WORLD.spawn.z) < 7.5) return false;
    if (Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z) < 12.5) return false;
    const cz = cliffLineZ(x);
    if (z > cz - 1 && z < cz + 10.5) return false;
    if (!spacing.canPlace(x, z, minDist)) return false;
    return true;
  };

  // ---- 枯立木 ----
  {
    const geos = [buildSnag(301)];
    const items: { matrix: THREE.Matrix4; color: THREE.Color }[][] = [[], []];
    let tries = 0;
    while (snagCount < 34 && tries < 3000) {
      tries++;
      const x = rng.float(-225, 225);
      const z = rng.float(-225, 225);
      const w = biomeWeights(x, z);
      const p = w.deep * 0.8 + w.valley * 0.55 + w.ancient * 0.45 + w.jungle * 0.3 + w.falls * 0.15 + 0.035;
      if (rng.float(0, 1) > p) continue;
      if (!canPlaceDead(x, z, 6.5)) continue;
      const s = rng.float(0.8, 1.25);
      dummy.position.set(x, heightAt(x, z) - 0.15, z);
      dummy.rotation.set(rng.float(-0.05, 0.05), rng.float(0, 6.28), rng.float(-0.06, 0.06));
      dummy.scale.set(s, s * rng.float(0.9, 1.15), s);
      dummy.updateMatrix();
      const vi = 0;
      const l = rng.float(0.82, 1.0);
      tmpColor.setRGB(l, l * 0.95, l * 0.88);
      items[vi].push({ matrix: dummy.matrix.clone(), color: tmpColor.clone() });
      spacing.add(x, z);
      colliders.addCircle(x, z, 0.42 * s + 0.12);
      snagCount++;
    }
    geos.forEach((g, i) => registerDeadwood(g, items[i], true, true));
  }

  // ---- 树桩 ----
  {
    const geos = [buildStump(401)];
    const items: { matrix: THREE.Matrix4; color: THREE.Color }[][] = [[], []];
    let tries = 0;
    while (stumpCount < 48 && tries < 4000) {
      tries++;
      const x = rng.float(-230, 230);
      const z = rng.float(-230, 230);
      const w = biomeWeights(x, z);
      const p = w.deep * 0.75 + w.ancient * 0.6 + w.valley * 0.45 + w.jungle * 0.4 + w.meadow * 0.14 + w.falls * 0.15;
      if (rng.float(0, 1) > p) continue;
      if (!canPlaceDead(x, z, 4.8)) continue;
      if (slopeAt(x, z) > 0.6) continue;
      const s = rng.float(0.75, 1.3);
      dummy.position.set(x, heightAt(x, z) - 0.05, z);
      dummy.rotation.set(0, rng.float(0, 6.28), 0);
      dummy.scale.set(s, s * rng.float(0.85, 1.15), s);
      dummy.updateMatrix();
      const vi = 0;
      const l = rng.float(0.84, 1.02);
      tmpColor.setRGB(l, l * 0.96, l * 0.88);
      items[vi].push({ matrix: dummy.matrix.clone(), color: tmpColor.clone() });
      spacing.add(x, z);
      colliders.addCircle(x, z, 0.72 * s);
      stumpCount++;
    }
    geos.forEach((g, i) => registerDeadwood(g, items[i], true, true));
  }

  // ---- 倒木与腐木 ----
  const logDecos: { matrix: THREE.Matrix4; halfLen: number; s: number }[] = [];
  {
    const geos = [buildLog(501)];
    const items: { matrix: THREE.Matrix4; color: THREE.Color }[][] = [[], [], []];
    let tries = 0;
    while (logCount < 56 && tries < 6000) {
      tries++;
      const x = rng.float(-220, 220);
      const z = rng.float(-220, 220);
      const w = biomeWeights(x, z);
      let p = w.deep * 0.85 + w.ancient * 0.65 + w.jungle * 0.55 + w.valley * 0.35 + w.meadow * 0.12 + w.falls * 0.12;
      if (rng.float(0, 1) > p) continue;
      if (slopeAt(x, z) > 0.42) continue;
      const vi = 0;
      const s = rng.float(0.8, 1.22);
      const yaw = rng.float(0, Math.PI * 2);
      const L = 6.2 * s;
      const dx = Math.cos(yaw);
      const dz = Math.sin(yaw);
      const x0 = x - dx * L * 0.5;
      const z0 = z - dz * L * 0.5;
      const x1 = x + dx * L * 0.5;
      const z1 = z + dz * L * 0.5;
      // 两端与中点都不能碰水 / 道路
      const ok = [canPlaceDead(x, z, 5.2, 2.1), canPlaceDead(x0, z0, 2.4, 2.1), canPlaceDead(x1, z1, 2.4, 2.1)];
      if (!ok[0] || !ok[1] || !ok[2]) continue;
      const h0 = heightAt(x0, z0);
      const h1 = heightAt(x1, z1);
      const hc = heightAt(x, z);
      if (Math.abs(h0 - hc) > 1.1 || Math.abs(h1 - hc) > 1.1) continue;
      // 构造贴合坡面的旋转矩阵（局部 X 为原木长轴）
      const xAxis = new THREE.Vector3(x1 - x0, h1 - h0, z1 - z0).normalize();
      const zAxis = new THREE.Vector3().crossVectors(xAxis, new THREE.Vector3(0, 1, 0));
      if (zAxis.lengthSq() < 1e-5) zAxis.set(0, 0, 1);
      zAxis.normalize();
      const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
      dummyPos.set(x, Math.max(hc, (h0 + h1) * 0.5) + 0.02, z);
      dummyMatrix.makeBasis(xAxis, yAxis, zAxis);
      dummyQuat.setFromRotationMatrix(dummyMatrix);
      dummyScale.set(s, s, s);
      dummyMatrix.compose(dummyPos, dummyQuat, dummyScale);
      const l = rng.float(0.86, 1.04);
      tmpColor.setRGB(l, l * 0.97, l * 0.9);
      items[vi].push({ matrix: dummyMatrix.clone(), color: tmpColor.clone() });
      logDecos.push({ matrix: dummyMatrix.clone(), halfLen: L * 0.5, s });
      spacing.add(x, z);
      // 倒木碰撞
      colliders.addCapsule(x0, z0, x1, z1, 0.42 * s + 0.18, 1.1);
      logCount++;
    }
    // 小跨度腐木更密集
    const geosShort = [buildLog(533)];
    const shortItems: { matrix: THREE.Matrix4; color: THREE.Color }[] = [];
    let shortCount = 0;
    tries = 0;
    while (shortCount < 26 && tries < 4000) {
      tries++;
      const x = rng.float(-205, 205);
      const z = rng.float(-205, 205);
      const w = biomeWeights(x, z);
      if (rng.float(0, 1) > w.deep * 0.75 + w.jungle * 0.6 + w.ancient * 0.55 + w.valley * 0.3 + w.meadow * 0.12) continue;
      if (slopeAt(x, z) > 0.35) continue;
      if (!canPlaceDead(x, z, 4.2, 2.2)) continue;
      const s = rng.float(0.5, 0.7);
      const yaw = rng.float(0, Math.PI * 2);
      const dx = Math.cos(yaw);
      const dz = Math.sin(yaw);
      const L = 6.2 * s;
      const x0 = x - dx * L * 0.5;
      const z0 = z - dz * L * 0.5;
      const x1 = x + dx * L * 0.5;
      const z1 = z + dz * L * 0.5;
      const h0 = heightAt(x0, z0);
      const h1 = heightAt(x1, z1);
      const xAxis = new THREE.Vector3(x1 - x0, h1 - h0, z1 - z0).normalize();
      const zAxis = new THREE.Vector3().crossVectors(xAxis, new THREE.Vector3(0, 1, 0)).normalize();
      const yAxis = new THREE.Vector3().crossVectors(zAxis, xAxis).normalize();
      dummyPos.set(x, (h0 + h1) * 0.5 + 0.02, z);
      dummyMatrix.makeBasis(xAxis, yAxis, zAxis);
      dummyQuat.setFromRotationMatrix(dummyMatrix);
      dummyScale.set(s, s, s);
      dummyMatrix.compose(dummyPos, dummyQuat, dummyScale);
      const l = rng.float(0.86, 1.05);
      tmpColor.setRGB(l, l * 0.97, l * 0.88);
      shortItems.push({ matrix: dummyMatrix.clone(), color: tmpColor.clone() });
      logDecos.push({ matrix: dummyMatrix.clone(), halfLen: L * 0.5, s });
      spacing.add(x, z);
      colliders.addCapsule(x0, z0, x1, z1, 0.36 * s + 0.15, 0.8);
      shortCount++;
      logCount++;
    }
    geos.forEach((g, i) => registerDeadwood(g, items[i], true, true));
    registerDeadwood(geosShort[0], shortItems, true, true);

    // ---- 倒木上的苔藓斑块与蘑菇簇（近景细节，LOD0 层） ----
    const axisTmp = new THREE.Vector3();
    const localP = new THREE.Vector3();
    for (const ld of logDecos) {
      const m = ld.matrix;
      axisTmp.set(m.elements[0], m.elements[1], m.elements[2]).normalize();
      const yawAlong = Math.atan2(-axisTmp.z, axisTmp.x);
      // 苔藓：沿倒木上表面 1~3 块
      const mossN = 1 + (rng.chance(0.55) ? 1 : 0) + (rng.chance(0.25) ? 1 : 0);
      for (let k = 0; k < mossN; k++) {
        const lx = rng.float(-0.72, 0.72) * ld.halfLen * 2;
        localP.set(lx, 0.83, rng.float(-0.09, 0.09));
        localP.applyMatrix4(m);
        const ms = rng.float(0.55, 1.0) * ld.s;
        const mm = makeDecoMatrix(localP.x, localP.y - 0.01, localP.z, ms * 1.3, ms * rng.float(0.5, 0.8), ms * 1.05, yawAlong + rng.float(-0.25, 0.25));
        const g = rng.float(0.62, 0.98);
        decoColor.setRGB(g * 0.92, g, g * 0.86);
        logMossCol.add(localP.x, localP.z, mm, decoColor);
        decoCounts.logMoss++;
        if (decoSamples.filter((q) => q.kind === 'logMoss').length < 4) decoSamples.push({ kind: 'logMoss', x: localP.x, y: localP.y, z: localP.z });
      }
      // 蘑菇：约 68% 的倒木长有 1~2 簇（长在侧面 / 上表面边缘）
      if (rng.chance(0.68)) {
        const clusters = rng.chance(0.3) ? 2 : 1;
        for (let k = 0; k < clusters; k++) {
          const lx = rng.float(-0.6, 0.6) * ld.halfLen * 2;
          const side = rng.chance(0.5) ? 1 : -1;
          localP.set(lx, 0.8, side * rng.float(0.1, 0.28));
          localP.applyMatrix4(m);
          const ms = rng.float(0.8, 1.4) * (0.75 + 0.25 * ld.s);
          const mm = makeDecoMatrix(localP.x, localP.y, localP.z, ms, ms * rng.float(0.9, 1.15), ms, rng.float(0, TAU));
          decoColor.setRGB(1, 1, 1);
          mushroomCol.add(localP.x, localP.z, mm, decoColor);
          decoCounts.mushrooms++;
          if (decoSamples.filter((q) => q.kind === 'mushroom').length < 4) decoSamples.push({ kind: 'mushroom', x: localP.x, y: localP.y, z: localP.z });
        }
      }
    }
  }

  // ---- 枯枝 ----
  {
    const geos = [buildTwig(601)];
    const items: { matrix: THREE.Matrix4; color: THREE.Color }[][] = [[], []];
    let count = 0;
    let tries = 0;
    while (count < 190 && tries < 5000) {
      tries++;
      const x = rng.float(-210, 210);
      const z = rng.float(-210, 210);
      const w = biomeWeights(x, z);
      if (rng.float(0, 1) > w.deep * 0.8 + w.ancient * 0.7 + w.jungle * 0.5 + w.valley * 0.4 + w.meadow * 0.25) continue;
      if (slopeAt(x, z) > 0.6) continue;
      const info = river.query(x, z);
      if (info.dist < info.halfWidth * 1.05 + 1.2) continue;
      const s = rng.float(0.8, 1.4);
      dummy.position.set(x, heightAt(x, z) + 0.02, z);
      dummy.rotation.set(rng.float(-0.05, 0.05), rng.float(0, 6.28), rng.float(-0.08, 0.08));
      dummy.scale.set(s, s, s);
      dummy.updateMatrix();
      const vi = 0;
      const l = rng.float(0.82, 1.05);
      tmpColor.setRGB(l, l * 0.94, l * 0.86);
      items[vi].push({ matrix: dummy.matrix.clone(), color: tmpColor.clone() });
      count++;
    }
    geos.forEach((g, i) => registerDeadwood(g, items[i], false, false));
  }

  const update = (_cameraPos: THREE.Vector3, elapsed: number) => {
    ancient.update(elapsed);
  };

  return {
    group,
    ancient,
    treeCount,
    snagCount,
    stumpCount,
    logCount,
    decoCounts,
    decoSamples,
    anchors,
    update,
  };
}
