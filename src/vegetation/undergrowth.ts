import * as THREE from 'three';
import { RNG, clamp, fbm, lerp, smoothstep } from '../core/noise';
import {
  ANCIENT_TREE_POS,
  POOL,
  WATERFALL,
  WORLD,
  biomeWeights,
  cliffLineZ,
  poolMetric,
  river,
  type BiomeWeights,
} from '../world/config';
import { heightAt, streamCenterX } from '../world/heightfield';
import type { ColliderGrid } from '../player/colliders';
import { EFFECT_LAYER } from '../core/pipeline';
import type { TextureSet } from './textures';
import { applyWind, type PlantMaterials } from './materials';
import { GeoBuilder, addTube, randomDir, smoothPath, type Blade4, type RGB } from './geometry';
import { ChunkInstancer, ChunkLodManager } from './instancer';
import { addFoliageCard } from './trees';

export interface UndergrowthHandle {
  group: THREE.Group;
  counts: {
    grass: number;
    flowers: number;
    ferns: number;
    bushes: number;
    reeds: number;
    banana: number;
    bamboo: number;
    lilyPads: number;
  };
  update(cameraPos: THREE.Vector3, elapsed: number): void;
}

const TAU = Math.PI * 2;
const V3 = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

function mixRGB(a: RGB, b: RGB, t: number): RGB {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}

/** 生态区域对植被的色调影响（线性乘色） */
function biomeTint(w: BiomeWeights, rng: RNG, kind: 'grass' | 'fern' | 'bush' | 'broad'): RGB {
  const base: RGB = [1, 1, 1];
  let r = base[0];
  let g = base[1];
  let b = base[2];
  const sum = w.meadow + w.deep + w.jungle + w.ancient + w.valley + w.falls + 1e-4;
  const m = w.meadow / sum;
  const d = w.deep / sum;
  const j = w.jungle / sum;
  const a = w.ancient / sum;
  const v = w.valley / sum;
  const f = w.falls / sum;
  if (kind === 'grass') {
    r = 0.93 + m * 0.07 - d * 0.22 - j * 0.26 + a * 0.0 - v * 0.02 + f * 0.0;
    g = 0.96 + m * 0.05 - d * 0.1 - j * 0.04 - v * 0.04 - a * 0.02;
    b = 0.9 + m * 0.04 - d * 0.16 - j * 0.2 + a * 0.02 - v * 0.04 + f * 0.04;
  } else if (kind === 'fern') {
    r = 0.9 + m * 0.14 - d * 0.2 - j * 0.18 + a * 0.02 + f * 0.04 - v * 0.1;
    g = 0.95 + m * 0.06 - d * 0.08 - j * 0.02 + f * 0.02 - v * 0.06;
    b = 0.82 + m * 0.06 - d * 0.12 - j * 0.14 + a * 0.02 + f * 0.02 - v * 0.08;
  } else if (kind === 'bush') {
    r = 0.88 + m * 0.18 - d * 0.18 - j * 0.2 + a * 0.02 + f * 0.02 - v * 0.08;
    g = 0.94 + m * 0.08 - d * 0.06 - j * 0.02 - v * 0.05;
    b = 0.8 + m * 0.08 - d * 0.12 - j * 0.14 + f * 0.02 - v * 0.08;
  } else {
    r = 0.9 + m * 0.14 - d * 0.16 - j * 0.22 + a * 0.04 - v * 0.06;
    g = 0.96 + m * 0.06 - d * 0.04 - j * 0.02 - v * 0.04;
    b = 0.82 + m * 0.06 - d * 0.1 - j * 0.14 + f * 0.02 - v * 0.06;
  }
  const l = rng.float(0.88, 1.1);
  return [clamp(r * l, 0.4, 1.3), clamp(g * l, 0.4, 1.3), clamp(b * l, 0.4, 1.3)];
}

// ===========================================================================
// 1. 草丛几何体
// ===========================================================================

interface TuftOpts {
  /** 草叶宽度倍率（宽叶草 > 1） */
  bladeW?: number;
  /** 枯黄叶比例偏移（0..1，越大越偏枯黄） */
  dryBias?: number;
  /** 每丛叶片数随机偏移（±） */
  bladeJitter?: number;
  /** 叶尖颜色亮度倍率 */
  lum?: number;
}

/**
 * 草叶 / 叶片独立运动参数（每片草、每片叶、每根枝条各不相同）：
 *   aGust = (相位 0..1, 频率倍率, 幅度倍率, 高度 m)
 *   aFlex = (初始倾斜 0..1, 响应速度, 恢复速度, 宽度 m)
 * 高度越高的草：摆幅更大、频率更低（更柔软）；短草：高频小幅；宽叶草略硬挺。
 */
function pickBlade(
  rng: RNG,
  height: number,
  opts: { freq?: [number, number]; amp?: [number, number]; resp?: [number, number]; recov?: [number, number]; lean?: [number, number]; width?: number } = {},
): { g: Blade4; f: Blade4 } {
  const freq = opts.freq ?? [clamp(1.3 - height * 0.6, 0.74, 1.34), clamp(1.42 - height * 0.55, 0.82, 1.42)];
  const amp = opts.amp ?? [clamp(0.56 + height * 0.66, 0.6, 1.38), clamp(0.78 + height * 0.86, 0.78, 1.5)];
  const resp = opts.resp ?? [clamp(1.15 - height * 0.28, 0.8, 1.16) - 0.08, clamp(1.15 - height * 0.28, 0.8, 1.16) + 0.1];
  const recov = opts.recov ?? [0.72, 1.35];
  const lean = opts.lean ?? [0.0, 0.24];
  return {
    g: [rng.float(0, 1), rng.float(freq[0], freq[1]), rng.float(amp[0], amp[1]), height],
    f: [rng.float(lean[0], lean[1]), rng.float(resp[0], resp[1]), rng.float(recov[0], recov[1]), opts.width ?? 0.03],
  };
}

function buildGrassTuftGeo(seed: number, bladeCount: number, hMin: number, hMax: number, tall = false, opt: TuftOpts = {}): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  b.enableBladeVars();
  const segs = tall ? 4 : 3;
  const bladeW = opt.bladeW ?? 1;
  const dryBias = opt.dryBias ?? 0;
  const lumK = opt.lum ?? 1;
  for (let k = 0; k < bladeCount; k++) {
    const yaw = rng.float(0, TAU);
    const dx = Math.cos(yaw);
    const dz = Math.sin(yaw);
    const sx = -dz;
    const sz = dx;
    const bx = rng.float(-0.13, 0.13) * (bladeW > 1.2 ? 1.25 : 1);
    const bz = rng.float(-0.13, 0.13) * (bladeW > 1.2 ? 1.25 : 1);
    const H = rng.float(hMin, hMax);
    const bend = rng.float(0.26, 0.66) * H * (bladeW > 1.3 ? 1.25 : 1);
    const w0 = rng.float(0.023, 0.038) * (tall ? 0.76 : 1) * bladeW;
    // 独立草叶参数：高草 / 宽叶略硬挺（宽叶频率 +10%）；每片草相位、频率、幅度、倾斜、响应 / 恢复速度均不同
    const bp = pickBlade(rng, H, {
      amp: [clamp(0.56 + H * 0.66, 0.6, 1.38) * (bladeW > 1.3 ? 0.9 : 1), clamp(0.78 + H * 0.86, 0.78, 1.5) * (bladeW > 1.3 ? 0.9 : 1)],
      freq: [clamp(1.3 - H * 0.6, 0.74, 1.34) * (bladeW > 1.3 ? 1.06 : 1), clamp(1.42 - H * 0.55, 0.82, 1.42) * (bladeW > 1.3 ? 1.06 : 1)],
      width: w0,
    });
    b.setBlade(bp.g, bp.f);
    const dry = rng.float(0, 1) + dryBias;
    const hue = rng.float(0.88, 1.12);
    // 多色阶：部分草叶偏黄绿、部分偏深青绿
    const tone = rng.float(0, 1);
    const cRoot: RGB = [0.008 * hue, 0.022 * hue, 0.006 * hue];
    const cMid: RGB = [0.026 * hue, 0.072 * hue, 0.017 * hue];
    const cTip: RGB =
      dry > 0.88
        ? [0.19 * hue, 0.175 * hue, 0.055 * hue]
        : tone < 0.2
          ? [0.085 * hue, 0.165 * hue, 0.028 * hue]
          : tone > 0.82
            ? [0.045 * hue, 0.135 * hue, 0.045 * hue]
            : [0.06 * hue * lumK, 0.16 * hue * lumK, 0.035 * hue * lumK];
    const nx = dx * 0.26;
    const ny = 0.95;
    const nz = dz * 0.26;
    let prevL = -1;
    let prevR = -1;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const y = H * (t - 0.07 * t * t);
      const out = bend * t * t;
      const cx = bx + dx * out;
      const cz = bz + dz * out;
      const width = w0 * Math.pow(1 - t, 0.78) * (0.8 + 0.45 * Math.sin(Math.PI * Math.min(1, t + 0.18)));
      const col = t < 0.5 ? mixRGB(cRoot, cMid, t * 2) : mixRGB(cMid, cTip, (t - 0.5) * 2);
      const w = Math.pow(t, 1.5);
      const l = b.pushVertex([cx - sx * width, y, cz - sz * width], V3.set(nx, ny, nz).normalize(), 0, t, col, w);
      const r = b.pushVertex([cx + sx * width, y, cz + sz * width], V3.set(nx, ny, nz).normalize(), 1, t, col, w);
      if (i > 0) b.idx.push(prevL, prevR, r, prevL, r, l);
      prevL = l;
      prevR = r;
    }
  }
  if (tall) {
    // 草穗
    const heads = 3;
    for (let k = 0; k < heads; k++) {
      const a = rng.float(0, TAU);
      const r0 = rng.float(0.02, 0.13);
      const bx = Math.cos(a) * r0;
      const bz = Math.sin(a) * r0;
      const H = rng.float(hMax * 1.0, hMax * 1.18);
      const hp = pickBlade(rng, H, { freq: [0.72, 0.95], amp: [1.2, 1.5], resp: [0.72, 0.92], recov: [0.62, 1.05], width: 0.014 });
      b.setBlade(hp.g, hp.f);
      const pts = [
        new THREE.Vector3(bx, 0, bz),
        new THREE.Vector3(bx + Math.cos(a) * 0.05, H * 0.5, bz + Math.sin(a) * 0.05),
        new THREE.Vector3(bx + Math.cos(a) * 0.14, H * 0.86, bz + Math.sin(a) * 0.14),
        new THREE.Vector3(bx + Math.cos(a) * 0.2, H, bz + Math.sin(a) * 0.2),
      ];
      addTube(b, pts, [0.005, 0.004, 0.012, 0.014], {
        radialSeg: 4,
        lump: 0,
        colorFn: (t) => (t > 0.7 ? [0.38, 0.32, 0.14] : [0.18, 0.26, 0.08]),
        windFn: (t) => Math.pow(t, 1.4),
      });
      const pts2 = [pts[2].clone(), pts[3].clone().add(new THREE.Vector3(Math.cos(a) * 0.03, H * 0.06, Math.sin(a) * 0.03))];
      addTube(b, pts2, [0.017, 0.003], {
        radialSeg: 4,
        lump: 0,
        colorFn: () => [0.42, 0.34, 0.16],
        windFn: () => 1.0,
      });
    }
  }
  return b.build();
}

/** 交叉卡片式草丛：用一张高覆盖率的草叶贴图快速铺出茂密草甸 */
function buildGrassCardGeo(seed: number, width = 1.15, height = 0.62): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  b.enableBladeVars();
  const planes = 2;
  for (let p = 0; p < planes; p++) {
    const yaw = (p / planes) * Math.PI + rng.float(-0.2, 0.2);
    const dx = Math.cos(yaw) * width * 0.5;
    const dz = Math.sin(yaw) * width * 0.5;
    const leanX = rng.float(-0.18, 0.18);
    const leanZ = rng.float(-0.18, 0.18);
    const h = height * rng.float(0.9, 1.12);
    // 每张草毯卡片是一小簇草：独立相位 / 频率 / 幅度；幅度适中避免整张卡片大幅平移
    const cp = pickBlade(rng, h, { freq: [0.82, 1.18], amp: [0.72, 1.16], resp: [0.8, 1.12], recov: [0.74, 1.3], lean: [0.0, 0.18], width: width * 0.5 });
    b.setBlade(cp.g, cp.f);
    const n = V3.set(-Math.sin(yaw) * 0.2, 0.95, Math.cos(yaw) * 0.2).normalize();
    const rootC: RGB = [0.5, 0.5, 0.5];
    const tipC: RGB = [1.02, 1.04, 0.95];
    // 单段卡片（根部 2 顶点 + 顶部 2 顶点）：顶点数从 12 降到 8，顶部仍略向外倾斜并随风摆动
    const bl = b.pushVertex([-dx, 0, -dz], n, 0, 0, rootC, 0);
    const br = b.pushVertex([dx, 0, dz], n, 1, 0, rootC, 0);
    const tl = b.pushVertex([-dx * 0.86 + leanX, h, -dz * 0.86 + leanZ], n, 0, 1, tipC, 1);
    const tr = b.pushVertex([dx * 0.86 + leanX, h, dz * 0.86 + leanZ], n, 1, 1, tipC, 1);
    b.idx.push(bl, br, tr, bl, tr, tl);
  }
  return b.build();
}

/** 贴地落叶小簇：3~4 片平躺的单叶卡片（使用 tex.singleLeaf），由实例色决定落叶色调 */
function buildFallenLeafGeo(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const n = 3 + Math.floor(rng.float(0, 2));
  for (let k = 0; k < n; k++) {
    const a = rng.float(0, TAU);
    const off = k === 0 ? 0 : rng.float(0.08, 0.24);
    const cx = Math.cos(a) * off;
    const cz = Math.sin(a) * off;
    const w = rng.float(0.17, 0.27);
    const h = rng.float(0.13, 0.21);
    const yaw = rng.float(0, TAU);
    const cos = Math.cos(yaw);
    const sin = Math.sin(yaw);
    const y = 0.012 + k * 0.005;
    const tiltX = rng.float(-0.12, 0.12);
    const tiltZ = rng.float(-0.12, 0.12);
    const pts: [number, number, number][] = [
      [cx - cos * w, y - sin * w * tiltX + cos * w * tiltZ, cz - sin * w],
      [cx + cos * w, y + sin * w * tiltX - cos * w * tiltZ, cz + sin * w],
      [cx + cos * w + sin * h * 0.4, y + h + cos * w * tiltZ, cz + sin * w - cos * h * 0.4],
      [cx - cos * w + sin * h * 0.4, y + h - sin * w * tiltX, cz - sin * w - cos * h * 0.4],
    ];
    const nrm = new THREE.Vector3(0, 1, 0);
    const lum = 0.8 + 0.25 * rng.float(0, 1);
    const col: RGB = [lum, lum, lum * 0.95];
    const base = b.vertexCount;
    b.pushVertex(pts[0], nrm, 0.0, 0.0, col, 0.08);
    b.pushVertex(pts[1], nrm, 1.0, 0.0, col, 0.08);
    b.pushVertex(pts[2], nrm, 1.0, 1.0, col, 0.14);
    b.pushVertex(pts[3], nrm, 0.0, 1.0, col, 0.14);
    b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return b.build();
}

// ===========================================================================
// 2. 野花几何体
// ===========================================================================

interface FlowerCfg {
  seed: number;
  petals: number;
  petalLen: number;
  petalWid: number;
  petalColor: RGB;
  petalTip: RGB;
  centerColor: RGB;
  height: number;
  blossoms: number;
  tilt: number;
  leafCount: number;
}

function addBlossom(b: GeoBuilder, cx: number, cy: number, cz: number, cfg: FlowerCfg, rng: RNG, wind: number) {
  const n = cfg.petals;
  const rot = rng.float(0, TAU);
  const upN = V3.set(0, 1, 0);
  const scale = rng.float(0.86, 1.12);
  for (let p = 0; p < n; p++) {
    const a = rot + (p / n) * TAU + rng.float(-0.08, 0.08);
    const ox = Math.cos(a);
    const oz = Math.sin(a);
    const tx = -oz;
    const tz = ox;
    const pl = cfg.petalLen * scale * rng.float(0.92, 1.08);
    const pw = cfg.petalWid * scale * rng.float(0.9, 1.1);
    const tilt = cfg.tilt + rng.float(-0.04, 0.06);
    const cyT = cy + 0.012;
    const baseCol: RGB = [cfg.petalColor[0] * 0.8, cfg.petalColor[1] * 0.8, cfg.petalColor[2] * 0.78];
    const midCol = mixRGB(cfg.petalColor, cfg.petalTip, 0.6);
    const tipCol = cfg.petalTip;
    const nrm = V3.set(-ox * 0.2, 0.95, -oz * 0.2).normalize();
    const base = b.pushVertex([cx + ox * 0.012, cyT, cz + oz * 0.012], nrm, 0.5, 0, baseCol, wind);
    const left = b.pushVertex(
      [cx + ox * pl * 0.52 - tx * pw * 0.5, cyT + pl * 0.52 * tilt + pw * 0.06, cz + oz * pl * 0.52 - tz * pw * 0.5],
      nrm,
      0,
      0.5,
      midCol,
      wind,
    );
    const tip = b.pushVertex([cx + ox * pl, cyT + pl * tilt * 1.15, cz + oz * pl], nrm, 0.5, 1, tipCol, wind);
    const right = b.pushVertex(
      [cx + ox * pl * 0.52 + tx * pw * 0.5, cyT + pl * 0.52 * tilt + pw * 0.06, cz + oz * pl * 0.52 + tz * pw * 0.5],
      nrm,
      1,
      0.5,
      midCol,
      wind,
    );
    b.idx.push(base, left, tip, base, tip, right);
  }
  // 花心
  const cr = cfg.petalLen * 0.3;
  const cn = V3.set(0, 1, 0);
  const ci = b.pushVertex([cx, cy + 0.03 + cfg.tilt * cr, cz], cn, 0.5, 0.5, cfg.centerColor, wind);
  const ringStart = b.vertexCount;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * TAU;
    b.pushVertex([cx + Math.cos(a) * cr, cy + 0.024 + cfg.tilt * cr, cz + Math.sin(a) * cr], cn, 0.5, 0.5, cfg.centerColor, wind);
  }
  for (let i = 0; i < 6; i++) {
    b.idx.push(ci, ringStart + i, ringStart + ((i + 1) % 6));
  }
}

function buildFlowerGeo(cfg: FlowerCfg): THREE.BufferGeometry {
  const rng = new RNG(cfg.seed);
  const b = new GeoBuilder();
  b.enableBladeVars();
  const stemColA: RGB = [0.055, 0.13, 0.035];
  const stemColB: RGB = [0.15, 0.29, 0.075];
  for (let k = 0; k < cfg.blossoms; k++) {
    const a = rng.float(0, TAU);
    const rr = cfg.blossoms > 1 ? rng.float(0.03, 0.16) : 0;
    const bx = Math.cos(a) * rr;
    const bz = Math.sin(a) * rr;
    const h = cfg.height * (cfg.blossoms > 1 ? rng.float(0.7, 1.12) : 1.0);
    const leanA = rng.float(0, TAU);
    const lean = rng.float(0.03, 0.14) * cfg.height;
    const topX = bx + Math.cos(leanA) * lean;
    const topZ = bz + Math.sin(leanA) * lean;
    // 花茎：柔软、独立相位；花朵顶点使用更慢的响应速度（见下），形成“花头轻微延迟”
    const sp = pickBlade(rng, h, { freq: [0.86, 1.16], amp: [0.78, 1.02], resp: [0.92, 1.14], recov: [0.78, 1.3], lean: [0.05, 0.24], width: 0.012 });
    b.setBlade(sp.g, sp.f);
    const pts = [
      new THREE.Vector3(bx, -0.02, bz),
      new THREE.Vector3(bx + (topX - bx) * 0.3, h * 0.42, bz + (topZ - bz) * 0.3),
      new THREE.Vector3(topX, h, topZ),
    ];
    addTube(b, pts, [0.013, 0.01, 0.008], {
      radialSeg: 3,
      lump: 0,
      vScale: 1,
      uRepeat: 1,
      colorFn: (t) => mixRGB(stemColA, stemColB, t),
      windFn: (t) => Math.pow(t, 1.5) * 0.8,
    });
    // 叶片
    for (let l = 0; l < cfg.leafCount; l++) {
      const t = rng.float(0.18, 0.58);
      const lx = lerp(bx, topX, t);
      const lz = lerp(bz, topZ, t);
      const ly = h * t;
      const la = rng.float(0, TAU);
      const ldx = Math.cos(la);
      const ldz = Math.sin(la);
      const ltx = -ldz;
      const ltz = ldx;
      const ll = rng.float(0.07, 0.12) * (0.7 + cfg.height);
      const lw = ll * 0.36;
      const lift = rng.float(0.02, 0.08);
      const col: RGB = [0.085, 0.19, 0.05];
      const nr = V3.set(ldx * 0.2, 0.9, ldz * 0.2).normalize();
      const w = Math.pow(t, 1.4) * 0.7;
      const i0 = b.pushVertex([lx, ly, lz], nr, 0.5, 0, [col[0] * 0.8, col[1] * 0.8, col[2] * 0.8], w);
      const i1 = b.pushVertex([lx + ldx * ll * 0.55 - ltx * lw, ly + lift, lz + ldz * ll * 0.55 - ltz * lw], nr, 0, 0.5, col, w);
      const i2 = b.pushVertex([lx + ldx * ll, ly + lift * 1.4, lz + ldz * ll], nr, 0.5, 1, [col[0] * 1.15, col[1] * 1.1, col[2] * 1.1], w);
      const i3 = b.pushVertex([lx + ldx * ll * 0.55 + ltx * lw, ly + lift, lz + ldz * ll * 0.55 + ltz * lw], nr, 1, 0.5, col, w);
      b.idx.push(i0, i1, i2, i0, i2, i3);
    }
    // 顶部花朵：响应更慢（0.52~0.68×）、摆幅略大 → 花头相对花茎存在延迟与回弹
    const headF: Blade4 = [sp.f[0], sp.f[1] * rng.float(0.52, 0.68), sp.f[2] * rng.float(0.86, 1.05), sp.f[3]];
    b.setBlade([sp.g[0], sp.g[1] * rng.float(0.94, 1.08), sp.g[2] * rng.float(1.06, 1.24), h], headF);
    addBlossom(b, topX, h, topZ, cfg, rng, 0.95);
    // 部分花在侧枝上多开一朵
    if (cfg.blossoms <= 3 && k === 0) {
      const sx = topX + rng.float(-0.07, 0.07);
      const sz = topZ + rng.float(-0.07, 0.07);
      addBlossom(b, sx, h * rng.float(0.72, 0.84), sz, cfg, rng, 0.8);
    }
  }
  return b.build();
}

function buildLupineGeo(seed: number, colorA: RGB, colorB: RGB, height: number, stems: number, seedB = 0): THREE.BufferGeometry {
  const rng = new RNG(seed + seedB);
  const b = new GeoBuilder();
  b.enableBladeVars();
  for (let s = 0; s < stems; s++) {
    const a = rng.float(0, TAU);
    const rr = rng.float(0.02, 0.18);
    const bx = Math.cos(a) * rr;
    const bz = Math.sin(a) * rr;
    const h = height * rng.float(0.72, 1.15);
    const leanA = rng.float(0, TAU);
    const lean = rng.float(0.03, 0.12) * h;
    const tx = bx + Math.cos(leanA) * lean;
    const tz = bz + Math.sin(leanA) * lean;
    const sp = pickBlade(rng, h, { freq: [0.8, 1.1], amp: [0.82, 1.08], resp: [0.9, 1.12], recov: [0.75, 1.25], lean: [0.05, 0.22], width: 0.015 });
    b.setBlade(sp.g, sp.f);
    addTube(
      b,
      [new THREE.Vector3(bx, -0.02, bz), new THREE.Vector3(lerp(bx, tx, 0.5) + 0.02, h * 0.5, lerp(bz, tz, 0.5)), new THREE.Vector3(tx, h, tz)],
      [0.015, 0.012, 0.007],
      { radialSeg: 3, lump: 0, vScale: 1, uRepeat: 1, colorFn: (t) => mixRGB([0.055, 0.13, 0.035], [0.14, 0.28, 0.07], t), windFn: (t) => Math.pow(t, 1.5) * 0.85 },
    );
    // 掌状复叶
    for (let l = 0; l < 3; l++) {
      const t = rng.float(0.2, 0.62);
      const lx = lerp(bx, tx, t);
      const lz = lerp(bz, tz, t);
      const ly = h * t;
      const la = rng.float(0, TAU);
      const ldx = Math.cos(la);
      const ldz = Math.sin(la);
      const ltx = -ldz;
      const ltz = ldx;
      const ll = rng.float(0.09, 0.14);
      const col: RGB = [0.085, 0.19, 0.055];
      const nrm = V3.set(0.1, 0.95, 0.1).normalize();
      const w = Math.pow(t, 1.4) * 0.7;
      for (let f = -2; f <= 2; f++) {
        const fa = la + f * 0.5;
        const fx = Math.cos(fa);
        const fz = Math.sin(fa);
        const fl = ll * (1 - Math.abs(f) * 0.12);
        const i0 = b.pushVertex([lx, ly, lz], nrm, 0.5, 0, col, w);
        const i1 = b.pushVertex([lx + fx * fl * 0.5 - fz * fl * 0.18, ly + 0.02, lz + fz * fl * 0.5 + fx * fl * 0.18], nrm, 0, 0.5, col, w);
        const i2 = b.pushVertex([lx + fx * fl, ly + 0.035, lz + fz * fl], nrm, 0.5, 1, [col[0] * 1.2, col[1] * 1.15, col[2] * 1.1], w);
        const i3 = b.pushVertex([lx + fx * fl * 0.5 + fz * fl * 0.18, ly + 0.02, lz + fz * fl * 0.5 - fx * fl * 0.18], nrm, 1, 0.5, col, w);
        b.idx.push(i0, i1, i2, i0, i2, i3);
      }
      void ltx;
      void ltz;
    }
    // 穗状花序（花穗响应稍慢于茎，存在轻微延迟与回弹）
    b.setBlade([sp.g[0], sp.g[1] * rng.float(0.95, 1.08), sp.g[2] * rng.float(1.08, 1.26), h], [sp.f[0], sp.f[1] * rng.float(0.58, 0.72), sp.f[2] * rng.float(0.82, 1.0), sp.f[3]]);
    const flowers = 14;
    for (let f = 0; f < flowers; f++) {
      const t = 0.42 + (f / (flowers - 1)) * 0.58;
      const fx = lerp(bx, tx, t);
      const fz = lerp(bz, tz, t);
      const fy = h * t + 0.02;
      const size = lerp(0.07, 0.032, (t - 0.42) / 0.58) * (0.85 + 0.3 * Math.sin(f * 1.7));
      const nrm = V3.set(0, 1, 0);
      const col = mixRGB(colorA, colorB, rng.float(0, 1));
      const wind = Math.pow(t, 1.4);
      for (let p = 0; p < 4; p++) {
        const pa = (p / 4) * TAU + f * 0.7;
        const ox = Math.cos(pa);
        const oz = Math.sin(pa);
        const tip: [number, number, number] = [fx + ox * size + 0.0, fy + size * 0.55, fz + oz * size];
        const l: [number, number, number] = [fx + ox * size * 0.3 - oz * size * 0.55, fy + size * 0.15, fz + oz * size * 0.3 + ox * size * 0.55];
        const r: [number, number, number] = [fx + ox * size * 0.3 + oz * size * 0.55, fy + size * 0.15, fz + oz * size * 0.3 - ox * size * 0.55];
        const i0 = b.pushVertex([fx, fy - size * 0.25, fz], nrm, 0.5, 0.2, [col[0] * 0.7, col[1] * 0.7, col[2] * 0.75], wind);
        const i1 = b.pushVertex(l, nrm, 0, 0.6, [col[0] * 0.9, col[1] * 0.9, col[2] * 0.95], wind);
        const i2 = b.pushVertex(tip, nrm, 0.5, 1, col, wind);
        const i3 = b.pushVertex(r, nrm, 1, 0.6, [col[0] * 0.9, col[1] * 0.9, col[2] * 0.95], wind);
        b.idx.push(i0, i1, i2, i0, i2, i3);
      }
    }
  }
  return b.build();
}

// ===========================================================================
// 3. 蕨类
// ===========================================================================

export function buildFernGeo(seed: number, fronds: number, lenMin: number, lenMax: number, arch = 0.82): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  b.enableBladeVars();
  const segs = 5;
  const cBase: RGB = [0.42, 0.52, 0.34];
  const cTip: RGB = [0.96, 1.0, 0.84];
  for (let f = 0; f < fronds; f++) {
    const yaw = (f / fronds) * TAU + rng.float(-0.28, 0.28);
    const dx = Math.cos(yaw);
    const dz = Math.sin(yaw);
    const sx = -dz;
    const sz = dx;
    const L = rng.float(lenMin, lenMax);
    const W = L * rng.float(0.36, 0.46);
    // 每片羽状复叶一条独立相位（不同叶片错开摆动）；叶尖 aWind 权重更大 → 末端摆幅明显
    const fp = pickBlade(rng, L, { freq: [0.74, 1.06], amp: [0.95, 1.32], resp: [0.82, 1.02], recov: [0.8, 1.25], lean: [0.0, 0.12], width: W });
    b.setBlade(fp.g, fp.f);
    const ox = rng.float(-0.08, 0.08);
    const oz = rng.float(-0.08, 0.08);
    const phase = rng.float(0.85, 1.12);
    let prev: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const out = L * (0.06 + 0.94 * Math.pow(t, 1.08));
      const y = L * (arch * Math.sin(t * Math.PI * 0.68 * phase) - 0.06 * t * t) + 0.03;
      const cx = ox + dx * out;
      const cz = oz + dz * out;
      const cy = y;
      const w = W * (0.32 + 0.68 * Math.sin(Math.PI * clamp(0.12 + 0.8 * t, 0, 1))) * (1 - 0.15 * t);
      const droop = w * 0.2;
      const col = mixRGB(cBase, cTip, Math.pow(t, 0.8));
      const edgeCol: RGB = [col[0] * 0.82, col[1] * 0.86, col[2] * 0.82];
      const wgt = Math.pow(t, 1.35);
      const n = V3.set(dx * 0.22, 0.94, dz * 0.22).normalize();
      const l = b.pushVertex([cx - sx * w * 0.5, cy - droop, cz - sz * w * 0.5], n, 0.02, 0.02 + t * 0.96, edgeCol, wgt);
      const m = b.pushVertex([cx, cy + 0.015, cz], n, 0.5, 0.02 + t * 0.96, col, wgt);
      const r = b.pushVertex([cx + sx * w * 0.5, cy - droop, cz + sz * w * 0.5], n, 0.98, 0.02 + t * 0.96, edgeCol, wgt);
      const cur = [l, m, r];
      if (i > 0) {
        b.idx.push(prev[0], prev[1], cur[1], prev[0], cur[1], cur[0]);
        b.idx.push(prev[1], prev[2], cur[2], prev[1], cur[2], cur[1]);
      }
      prev = cur;
    }
  }
  return b.build();
}

// ===========================================================================
// 4. 灌木
// ===========================================================================

function buildBushGeo(seed: number, cards: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  b.enableBladeVars();
  const center = new THREE.Vector3(0, 0.72, 0);
  for (let k = 0; k < cards; k++) {
    const a = rng.float(0, TAU);
    const elev = rng.float(-0.15, 1.15);
    const rr = rng.float(0.22, 0.95);
    const cx = Math.cos(a) * Math.cos(elev) * rr;
    const cy = 0.72 + Math.sin(elev) * rr * 0.85;
    const cz = Math.sin(a) * Math.cos(elev) * rr;
    const pos = new THREE.Vector3(cx, Math.max(0.28, cy), cz);
    const dir = new THREE.Vector3(Math.cos(a) * Math.cos(elev), Math.sin(elev) + 0.15, Math.sin(a) * Math.cos(elev)).normalize();
    const size = rng.float(0.92, 1.32);
    const lum = clamp(0.6 + 0.3 * smoothstep(0.1, 1.0, (pos.y - 0.2) / 1.1) + rng.float(-0.05, 0.08), 0.5, 1.02);
    // 多枝条各自独立：外围枝叶摆幅大、频率略低，中心枝干稳定（aWind 权重 + 幅度倍率同时按径向衰减）
    const outer = clamp((rr - 0.2) / 0.75, 0, 1);
    const bp = pickBlade(rng, 1.25, {
      freq: [1.22 - outer * 0.26, 1.5 - outer * 0.26],
      amp: [0.55 + outer * 0.42, 0.78 + outer * 0.62],
      resp: [0.82 + outer * 0.1, 1.02 + outer * 0.12],
      recov: [0.78, 1.28],
      lean: [0.0, 0.15],
      width: size * 0.5,
    });
    b.setBlade(bp.g, bp.f);
    addFoliageCard(b, pos, dir, size, size * rng.float(0.82, 1.08), rng, lum, 0.16 + 0.62 * (rr / 0.95), center);
    if (rng.chance(0.45)) {
      const p2 = new THREE.Vector3((cx + rng.float(-0.3, 0.3)) * 0.8, Math.max(0.3, cy + rng.float(-0.3, 0.25)), (cz + rng.float(-0.3, 0.3)) * 0.8);
      const s2 = size * rng.float(0.75, 0.95);
      const bp2 = pickBlade(rng, 1.25, {
        freq: [1.25 - outer * 0.24, 1.52 - outer * 0.24],
        amp: [0.6 + outer * 0.42, 0.84 + outer * 0.62],
        resp: [0.8 + outer * 0.1, 1.0 + outer * 0.12],
        recov: [0.78, 1.28],
        lean: [0.0, 0.15],
        width: s2 * 0.5,
      });
      b.setBlade(bp2.g, bp2.f);
      addFoliageCard(b, p2, dir, s2, s2, rng, lum * 0.9, 0.2 + 0.6 * (rr / 0.95), center);
    }
  }
  return b.build();
}

// ===========================================================================
// 5. 芦苇 / 香蒲
// ===========================================================================

function buildReedGeo(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  b.enableBladeVars();
  const bladeCount = 10;
  for (let k = 0; k < bladeCount; k++) {
    const yaw = rng.float(0, TAU);
    const dx = Math.cos(yaw);
    const dz = Math.sin(yaw);
    const sx = -dz;
    const sz = dx;
    const bx = rng.float(-0.16, 0.16);
    const bz = rng.float(-0.16, 0.16);
    const H = rng.float(0.95, 1.65);
    const bend = rng.float(0.25, 0.7) * H;
    const w0 = rng.float(0.025, 0.042);
    const rp = pickBlade(rng, H, { freq: [0.66, 0.92], amp: [1.1, 1.42], resp: [0.72, 0.94], recov: [0.66, 1.12], lean: [0.03, 0.24], width: w0 });
    b.setBlade(rp.g, rp.f);
    const hue = rng.float(0.85, 1.08);
    const cRoot: RGB = [0.035 * hue, 0.075 * hue, 0.022 * hue];
    const cMid: RGB = [0.1 * hue, 0.22 * hue, 0.05 * hue];
    const cTip: RGB = rng.chance(0.25) ? [0.3 * hue, 0.3 * hue, 0.11 * hue] : [0.2 * hue, 0.34 * hue, 0.09 * hue];
    const segs = 5;
    const n = V3.set(dx * 0.2, 0.95, dz * 0.2).normalize();
    let prevL = -1;
    let prevR = -1;
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const y = H * (t - 0.06 * t * t);
      const out = bend * t * t;
      const cx = bx + dx * out;
      const cz = bz + dz * out;
      const width = w0 * Math.pow(1 - t, 0.6) * (0.8 + 0.35 * Math.sin(Math.PI * Math.min(1, t + 0.2)));
      const col = t < 0.5 ? mixRGB(cRoot, cMid, t * 2) : mixRGB(cMid, cTip, (t - 0.5) * 2);
      const w = Math.pow(t, 1.45);
      const l = b.pushVertex([cx - sx * width, y, cz - sz * width], n, 0, t, col, w);
      const r = b.pushVertex([cx + sx * width, y, cz + sz * width], n, 1, t, col, w);
      if (i > 0) b.idx.push(prevL, prevR, r, prevL, r, l);
      prevL = l;
      prevR = r;
    }
  }
  // 香蒲棒
  const cattails = 4;
  for (let k = 0; k < cattails; k++) {
    const yaw = rng.float(0, TAU);
    const dx = Math.cos(yaw);
    const dz = Math.sin(yaw);
    const bx = rng.float(-0.12, 0.12);
    const bz = rng.float(-0.12, 0.12);
    const H = rng.float(1.5, 2.1);
    const ctp = pickBlade(rng, H, { freq: [0.62, 0.86], amp: [1.05, 1.35], resp: [0.7, 0.9], recov: [0.66, 1.1], lean: [0.02, 0.18], width: 0.02 });
    b.setBlade(ctp.g, ctp.f);
    const pts = [
      new THREE.Vector3(bx, 0, bz),
      new THREE.Vector3(bx + dx * 0.05, H * 0.45, bz + dz * 0.05),
      new THREE.Vector3(bx + dx * 0.14, H * 0.82, bz + dz * 0.14),
      new THREE.Vector3(bx + dx * 0.19, H, bz + dz * 0.19),
    ];
    addTube(b, pts, [0.012, 0.01, 0.008, 0.006], {
      radialSeg: 4,
      lump: 0,
      colorFn: (t) => mixRGB([0.07, 0.15, 0.04], [0.2, 0.3, 0.085], t),
      windFn: (t) => Math.pow(t, 1.5) * 0.9,
    });
    const head0 = pts[2].clone().lerp(pts[3], 0.08);
    const head1 = pts[2].clone().lerp(pts[3], 0.74);
    const headPts = [head0, head0.clone().lerp(head1, 0.35), head0.clone().lerp(head1, 0.7), head1];
    addTube(b, headPts, [0.015, 0.028, 0.026, 0.012], {
      radialSeg: 6,
      lump: 0.04,
      colorFn: (t) => mixRGB([0.16, 0.075, 0.03], [0.28, 0.15, 0.065], t),
      windFn: () => 0.95,
      capStart: true,
      capEnd: true,
    });
    // 顶端细尖
    addTube(b, [head1, pts[3].clone().add(new THREE.Vector3(dx * 0.02, 0.16, dz * 0.02))], [0.01, 0.003], {
      radialSeg: 4,
      lump: 0,
      colorFn: () => [0.26, 0.23, 0.11],
      windFn: () => 1.0,
    });
  }
  return b.build();
}

// ===========================================================================
// 6. 芭蕉 / 大叶植物
// ===========================================================================

function buildBananaLeafGeo(seed: number, leafCount: number, lenMin: number, lenMax: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const segs = 6;
  const cBase: RGB = [0.46, 0.6, 0.42];
  const cTip: RGB = [0.88, 0.94, 0.78];
  for (let l = 0; l < leafCount; l++) {
    const yaw = (l / leafCount) * TAU + rng.float(-0.35, 0.35);
    const dx = Math.cos(yaw);
    const dz = Math.sin(yaw);
    const sx = -dz;
    const sz = dx;
    const len = rng.float(lenMin, lenMax);
    const startY = rng.float(0.55, 1.15);
    const ox = dx * rng.float(0.05, 0.16);
    const oz = dz * rng.float(0.05, 0.16);
    const phase = rng.float(0.9, 1.12);
    const Wmax = len * rng.float(0.32, 0.4);
    const hue = rng.float(0.9, 1.08);
    const cb: RGB = [cBase[0] * hue, cBase[1] * hue, cBase[2] * hue];
    let prev: number[] = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const out = len * (0.05 + 0.95 * Math.pow(t, 0.95));
      const y = startY + len * (0.68 * Math.sin(t * Math.PI * 0.64 * phase) - 0.36 * Math.pow(t, 1.7));
      const cx = ox + dx * out;
      const cz = oz + dz * out;
      const w = Wmax * Math.pow(Math.sin(Math.PI * clamp(0.07 + 0.9 * t, 0, 1)), 0.52);
      const droop = w * 0.16;
      const col = mixRGB(cb, cTip, Math.pow(t, 0.7));
      const edge: RGB = [col[0] * 0.82, col[1] * 0.86, col[2] * 0.8];
      const wgt = 0.18 + 0.82 * Math.pow(t, 1.25);
      const n = V3.set(dx * 0.25, 0.93, dz * 0.25).normalize();
      const li = b.pushVertex([cx - sx * w * 0.5, y - droop, cz - sz * w * 0.5], n, 0.02, 0.01 + t * 0.98, edge, wgt);
      const mi = b.pushVertex([cx, y + 0.02, cz], n, 0.5, 0.01 + t * 0.98, col, wgt);
      const ri = b.pushVertex([cx + sx * w * 0.5, y - droop, cz + sz * w * 0.5], n, 0.98, 0.01 + t * 0.98, edge, wgt);
      const cur = [li, mi, ri];
      if (i > 0) {
        b.idx.push(prev[0], prev[1], cur[1], prev[0], cur[1], cur[0]);
        b.idx.push(prev[1], prev[2], cur[2], prev[1], cur[2], cur[1]);
      }
      prev = cur;
    }
  }
  return b.build();
}

function buildBananaStemGeo(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const lean = rng.float(-0.2, 0.2);
  const pts = [
    new THREE.Vector3(0, -0.1, 0),
    new THREE.Vector3(lean * 0.2, 0.4, rng.float(-0.1, 0.1)),
    new THREE.Vector3(lean * 0.6, 0.85, rng.float(-0.15, 0.15)),
    new THREE.Vector3(lean, 1.2, rng.float(-0.2, 0.2)),
  ];
  const tr = smoothPath(pts, [0.16, 0.125, 0.1, 0.075], 2);
  addTube(b, tr.points, tr.radii, {
    radialSeg: 6,
    lump: 0.05,
    vScale: 1.2,
    uRepeat: 1,
    colorFn: (t, ang) => {
      const ring = smoothstep(0.65, 0.95, Math.abs(Math.sin(t * 12 + ang * 0.2)));
      return mixRGB([0.42, 0.56, 0.3], [0.62, 0.7, 0.44], ring * 0.5);
    },
    windFn: (t) => t * 0.15,
  });
  return b.build();
}

// ===========================================================================
// 7. 竹子
// ===========================================================================

function buildBambooStalkGeo(seed: number, height: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const nodes = 13;
  const pts: THREE.Vector3[] = [];
  const radii: number[] = [];
  const bendA = rng.float(0, TAU);
  const bendAmt = rng.float(0.25, 0.7);
  for (let i = 0; i < nodes; i++) {
    const t = i / (nodes - 1);
    const bend = bendAmt * Math.pow(t, 2.2);
    pts.push(new THREE.Vector3(Math.cos(bendA) * bend + Math.sin(t * 2.2 + bendA) * 0.12 * t, height * t - 0.15, Math.sin(bendA) * bend + Math.cos(t * 1.8 + bendA) * 0.12 * t));
    radii.push(lerp(0.062, 0.018, Math.pow(t, 0.85)) * (i === 0 ? 1.3 : 1));
  }
  addTube(b, pts, radii, {
    radialSeg: 6,
    lump: 0.025,
    vScale: 1.4,
    uRepeat: 1,
    colorFn: (t) => {
      const f = t * (nodes - 1);
      const d = Math.abs(f - Math.round(f));
      const nodeK = 1 - smoothstep(0.0, 0.22, d);
      // 线性空间下的竹青与淡黄绿竹节，避免过亮发白
      const base = mixRGB([0.028, 0.105, 0.028], [0.075, 0.19, 0.05], t);
      const nodeC: RGB = [0.15, 0.22, 0.075];
      return [lerp(base[0], nodeC[0], nodeK), lerp(base[1], nodeC[1], nodeK), lerp(base[2], nodeC[2], nodeK)];
    },
    windFn: (t) => Math.pow(t, 1.7),
  });
  return b.build();
}

function buildBambooLeavesGeo(seed: number, height: number, bend: number, bendA: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const cards = 9;
  const center = new THREE.Vector3(0, height * 0.8, 0);
  for (let k = 0; k < cards; k++) {
    const t = lerp(0.5, 0.98, k / (cards - 1));
    const bendR = bend * Math.pow(t, 2.2);
    const sx = Math.cos(bendA) * bendR + Math.sin(t * 2.2 + bendA) * 0.12 * t;
    const sz = Math.sin(bendA) * bendR + Math.cos(t * 1.8 + bendA) * 0.12 * t;
    const a = rng.float(0, TAU);
    const off = rng.float(0.15, 0.85);
    const pos = new THREE.Vector3(sx + Math.cos(a) * off, height * t + rng.float(-0.3, 0.15), sz + Math.sin(a) * off);
    const dir = new THREE.Vector3(Math.cos(a) * 0.75, rng.float(0.15, 0.65), Math.sin(a) * 0.75).normalize();
    const size = rng.float(1.25, 1.85);
    const lum = clamp(0.72 + 0.24 * (t - 0.5) + rng.float(-0.06, 0.08), 0.6, 1.05);
    addFoliageCard(b, pos, dir, size, size * rng.float(0.75, 0.95), rng, lum, 0.35 + 0.65 * Math.pow(t, 1.5), center);
  }
  return b.build();
}

// ===========================================================================
// 8. 睡莲
// ===========================================================================

function buildLilyPadGeo(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const segs = 12;
  const notch = rng.float(0.35, 0.6);
  const centerN = V3.set(0, 1, 0);
  const ci = b.pushVertex([0, 0.015, 0], centerN, 0.5, 0.5, [0.22, 0.42, 0.16], 0.0);
  const ring: number[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = notch + (i / segs) * (TAU - 0.5);
    const r = 0.42 * (0.92 + 0.08 * Math.sin(a * 3 + seed));
    const edge: RGB = [0.36, 0.6, 0.22];
    const mid: RGB = [0.27, 0.5, 0.18];
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    ring.push(b.pushVertex([x, 0.015 + 0.012 * Math.cos(a * 2), z], V3.set(x * 0.15, 1, z * 0.15).normalize(), 0.5 + 0.5 * Math.cos(a), 0.5 + 0.5 * Math.sin(a), i === 0 || i === segs ? mid : edge, 0.0));
  }
  for (let i = 0; i < segs; i++) {
    b.idx.push(ci, ring[i + 1], ring[i]);
  }
  return b.build();
}

function buildLotusGeo(seed: number): THREE.BufferGeometry {
  const rng = new RNG(seed);
  const b = new GeoBuilder();
  const rings = [
    { n: 7, len: 0.19, tilt: 0.85, col: [0.95, 0.82, 0.86] as RGB, y: 0.1 },
    { n: 6, len: 0.15, tilt: 1.1, col: [0.92, 0.58, 0.7] as RGB, y: 0.09 },
  ];
  for (const r of rings) {
    for (let p = 0; p < r.n; p++) {
      const a = (p / r.n) * TAU + rng.float(-0.15, 0.15);
      const ox = Math.cos(a);
      const oz = Math.sin(a);
      const tx = -oz;
      const tz = ox;
      const pl = r.len * rng.float(0.9, 1.1);
      const pw = pl * 0.5;
      const nrm = V3.set(ox * 0.2, 0.95, oz * 0.2).normalize();
      const w = 0.6;
      const base = b.pushVertex([ox * 0.02, r.y, oz * 0.02], nrm, 0.5, 0, [0.98, 0.9, 0.82], w);
      const left = b.pushVertex([ox * pl * 0.55 - tx * pw, r.y + pl * r.tilt * 0.45, oz * pl * 0.55 - tz * pw], nrm, 0, 0.5, r.col, w);
      const tip = b.pushVertex([ox * pl * 0.72, r.y + pl * r.tilt, oz * pl * 0.72], nrm, 0.5, 1, [1.0, 0.95, 0.95], w);
      const right = b.pushVertex([ox * pl * 0.55 + tx * pw, r.y + pl * r.tilt * 0.45, oz * pl * 0.55 + tz * pw], nrm, 1, 0.5, r.col, w);
      b.idx.push(base, left, tip, base, tip, right);
    }
  }
  return b.build();
}

// ===========================================================================
// 主入口：散布与实例化
// ===========================================================================

export function createUndergrowth(
  scene: THREE.Scene,
  tex: TextureSet,
  mats: PlantMaterials,
  colliders: ColliderGrid,
): UndergrowthHandle {
  void scene;
  const group = new THREE.Group();
  group.name = 'undergrowth';
  scene.add(group);
  const lod = new ChunkLodManager();
  const rng = new RNG(909090);
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();

  const waterBlocked = (x: number, z: number, margin: number): boolean => {
    const info = river.query(x, z);
    if (info.dist < info.halfWidth * 1.05 + margin) return true;
    const pm = poolMetric(x, z);
    if (pm.r < pm.edge + margin) return true;
    if (z < -146 && z > -250 && Math.abs(x - streamCenterX(z)) < 6.2 + margin) return true;
    return false;
  };
  const slopeAt = (x: number, z: number): number => {
    const e = 1.1;
    const hx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
    const hz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
    return Math.hypot(hx, hz);
  };
  const onCliffFace = (x: number, z: number): boolean => {
    const cz = cliffLineZ(x);
    return z > cz - 0.5 && z < cz + 10.5;
  };
  const nearSpawn = (x: number, z: number, r: number) => Math.hypot(x - WORLD.spawn.x, z - WORLD.spawn.z) < r;

  const makeMatrix = (x: number, y: number, z: number, sx: number, sy: number, sz: number, yaw: number, tiltX = 0, tiltZ = 0): THREE.Matrix4 => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(tiltX, yaw, tiltZ, 'YXZ');
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    return dummy.matrix.clone();
  };

  const counts = { grass: 0, flowers: 0, ferns: 0, bushes: 0, reeds: 0, banana: 0, bamboo: 0, lilyPads: 0 };

  // ---------------------------------------------------------------------
  // 草地
  // ---------------------------------------------------------------------
  {
    // 性能：草簇单丛叶片数与总量适度收敛（草毯卡片保持覆盖密度），降低林下高 overdraw 区域的顶点/片元压力
    const grassDefs = [
      { geo: buildGrassTuftGeo(11, 7, 0.24, 0.45), target: 5100, name: 'grass-a', keep: 1.0 },
      { geo: buildGrassTuftGeo(23, 6, 0.32, 0.58), target: 4100, name: 'grass-b', keep: 0.92 },
      { geo: buildGrassTuftGeo(37, 4, 0.5, 0.82, true), target: 1900, name: 'grass-tall', keep: 0.78 },
      // 新增：矮草（贴地细密）与宽叶草（偏干、叶形更宽）
      { geo: buildGrassTuftGeo(53, 7, 0.12, 0.27, false, { bladeW: 1.12, lum: 1.06 }), target: 2300, name: 'grass-low', keep: 1.05 },
      { geo: buildGrassTuftGeo(61, 5, 0.28, 0.52, false, { bladeW: 1.62, dryBias: 0.14, lum: 0.96 }), target: 1400, name: 'grass-wide', keep: 0.95 },
    ];
    const instancers = grassDefs.map((d) => new ChunkInstancer(d.name, 64));
    const got = [0, 0, 0, 0, 0];
    let tries = 0;
    const maxTries = 125000;
    const tuftTotal = 19200;
    while (tries < maxTries && got[0] + got[1] + got[2] + got[3] + got[4] < tuftTotal) {
      tries++;
      const x = rng.float(-226, 226);
      const z = rng.float(-226, 226);
      const r = Math.hypot(x, z);
      if (r > 226) continue;
      const w = biomeWeights(x, z);
      const info = river.query(x, z);
      const edge = info.halfWidth * 1.05;
      if (info.dist < edge + 0.35) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 0.5) continue;
      if (z < -146 && z > -250 && Math.abs(x - streamCenterX(z)) < 5.6) continue;
      const cz = cliffLineZ(x);
      const cliffF = z > cz - 0.5 && z < cz + 10.5 ? 0 : 1;
      if (cliffF === 0) continue;
      const nearRiver = info.dist < edge + 15 ? 1 - smoothstep(edge + 1, edge + 15, info.dist) : 0;
      let density =
        0.08 +
        w.meadow * 1.08 +
        w.deep * 0.5 +
        w.jungle * 0.6 +
        w.ancient * 0.42 +
        w.valley * 0.44 +
        w.falls * 0.28 +
        nearRiver * 0.34;
      const patch = fbm(x * 0.045 + 3.1, z * 0.045 - 1.7, 2, 1201);
      // 自然疏密：大尺度斑块 + 细碎簇状
      const clump = fbm(x * 0.17 - 2.3, z * 0.17 + 5.1, 2, 1307);
      density *= 0.34 + 1.22 * smoothstep(0.22, 0.74, patch);
      density *= 0.72 + 0.56 * smoothstep(0.3, 0.72, clump);
      if (nearSpawn(x, z, 50)) density *= 1.85;
      if (nearSpawn(x, z, 18)) density *= 1.25;
      density *= smoothstep(6.8, 11, Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z) + 4.5);
      density = clamp(density, 0, 0.95);
      if (rng.float(0, 1) > density) continue;
      if (slopeAt(x, z) > 0.95) continue;
      // 选择变体：高草偏好湿润 / 深林 / 草甸边缘；矮草偏好草甸；宽叶草偏好山谷 / 古树 / 草甸
      const wTall = clamp(w.deep * 0.36 + w.jungle * 0.34 + nearRiver * 0.22 + w.meadow * 0.08 + w.valley * 0.22 + 0.05, 0.04, 0.44);
      const wLow = clamp(w.meadow * 0.3 + nearRiver * 0.14 + 0.05, 0.05, 0.34);
      const wWide = clamp(w.valley * 0.24 + w.ancient * 0.2 + w.meadow * 0.13 + 0.04, 0.04, 0.28);
      const wRest = Math.max(0, 1 - wTall - wLow - wWide);
      const tallW = wTall;
      const rPick = rng.float(0, 1);
      let vi: number;
      if (rPick < tallW) vi = 2;
      else if (rPick < tallW + wLow) vi = 3;
      else if (rPick < tallW + wLow + wWide) vi = 4;
      else vi = rPick < tallW + wLow + wWide + wRest * 0.52 ? 0 : 1;
      if (got[vi] >= grassDefs[vi].target) {
        // 回退到仍有余量的变体
        let found = -1;
        for (let k = 1; k < 5; k++) {
          const cand = (vi + k) % 5;
          if (got[cand] < grassDefs[cand].target) {
            found = cand;
            break;
          }
        }
        if (found < 0) continue;
        vi = found;
      }
      // 草丛不能长在很湿的沙岸 / 水边
      let shoreCut = 1;
      if (info.dist < edge + 2.4) shoreCut *= 0.35 + 0.65 * smoothstep(edge + 0.35, edge + 2.4, info.dist);
      if (pm.r < pm.edge + 3.0) shoreCut *= 0.3 + 0.7 * smoothstep(pm.edge + 0.5, pm.edge + 3.0, pm.r);
      if (rng.float(0, 1) > shoreCut) continue;
      const scale = rng.float(0.72, 1.4) * (1 + w.deep * 0.18 + w.jungle * 0.2 + w.meadow * 0.06)
        * (vi === 3 ? rng.float(0.85, 1.3) : 1) * (vi === 2 ? rng.float(0.8, 1.28) : 1);
      const y = heightAt(x, z) - 0.03;
      const col = biomeTint(w, rng, 'grass');
      // 多绿色色阶：嫩绿 / 深青绿 / 黄绿，亮度随机
      const tone = rng.float(0, 1);
      const lum = rng.float(0.8, 1.2);
      if (tone < 0.16) {
        col[0] = col[0] * 1.16 + 0.018;
        col[1] = col[1] * 1.07;
        col[2] = col[2] * 0.72;
      } else if (tone > 0.85) {
        col[0] *= 0.8;
        col[1] *= 0.94;
        col[2] *= 1.08;
      }
      col[0] *= lum;
      col[1] *= lum;
      col[2] *= lum;
      // 草甸局部干草斑
      if (w.meadow > 0.4 && patch > 0.62) {
        col[0] *= 1.08;
        col[2] *= 0.82;
      }
      // 靠近河流 / 水潭的湿润草地：颜色压暗、偏冷绿
      const wetK = clamp(clamp(1 - (info.dist - edge) / 8.5, 0, 1) + clamp(1 - (pm.r - pm.edge) / 9.0, 0, 1), 0, 1);
      if (wetK > 0.01) {
        col[0] *= 1 - 0.32 * wetK;
        col[1] *= 1 - 0.14 * wetK;
        col[2] *= 1 - 0.03 * wetK;
      }
      instancers[vi].add(x, z, makeMatrix(x, y, z, scale, scale * rng.float(0.82, 1.2), scale, rng.float(0, TAU)), tmpColor.setRGB(col[0], col[1], col[2]).clone());
      got[vi]++;
      counts.grass++;
    }
    instancers.forEach((inst, i) => {
      const recs = inst.build(group, grassDefs[i].geo, mats.grass, { maxDist: 88, castShadow: false, receiveShadow: true, name: grassDefs[i].name });
      lod.add(recs);
    });
  }

  // ---------------------------------------------------------------------
  // 草毯：交叉卡片式密草（草甸与林下地被）
  // ---------------------------------------------------------------------
  {
    const inst = new ChunkInstancer('grass-carpet', 76);
    const geo = buildGrassCardGeo(41, 1.2, 0.64);
    let placed = 0;
    let tries = 0;
    while (placed < 29000 && tries < 140000) {
      tries++;
      const x = rng.float(-228, 228);
      const z = rng.float(-228, 228);
      if (Math.hypot(x, z) > 228) continue;
      const w = biomeWeights(x, z);
      const info = river.query(x, z);
      const edge = info.halfWidth * 1.05;
      if (info.dist < edge + 0.45) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 0.7) continue;
      if (z < -146 && z > -250 && Math.abs(x - streamCenterX(z)) < 5.8) continue;
      const czLine = cliffLineZ(x);
      if (z > czLine - 0.5 && z < czLine + 10.5) continue;
      const nearRiver = info.dist < edge + 16 ? 1 - smoothstep(edge + 1, edge + 16, info.dist) : 0;
      let density =
        0.05 +
        w.meadow * 1.15 +
        w.deep * 0.5 +
        w.jungle * 0.62 +
        w.ancient * 0.5 +
        w.valley * 0.48 +
        w.falls * 0.34 +
        nearRiver * 0.34;
      const patch = fbm(x * 0.045 + 3.1, z * 0.045 - 1.7, 2, 1201);
      const clump = fbm(x * 0.17 - 2.3, z * 0.17 + 5.1, 2, 1307);
      density *= 0.34 + 1.2 * smoothstep(0.22, 0.74, patch);
      density *= 0.74 + 0.52 * smoothstep(0.3, 0.72, clump);
      if (nearSpawn(x, z, 52)) density *= 1.5;
      if (nearSpawn(x, z, 20)) density *= 1.12;
      density *= smoothstep(6.8, 10.5, Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z) + 4.5);
      density = clamp(density, 0, 0.96);
      if (rng.float(0, 1) > density) continue;
      if (slopeAt(x, z) > 0.95) continue;
      // 沙岸处草变稀
      if (info.dist < edge + 2.2 && rng.float(0, 1) > 0.25 + 0.75 * smoothstep(edge + 0.45, edge + 2.2, info.dist)) continue;
      if (pm.r < pm.edge + 2.8 && rng.float(0, 1) > 0.3 + 0.7 * smoothstep(pm.edge + 0.7, pm.edge + 2.8, pm.r)) continue;
      const scale = rng.float(0.8, 1.5) * (1 + w.deep * 0.14 + w.jungle * 0.22 + w.meadow * 0.06);
      const y = heightAt(x, z) - 0.025;
      const col = biomeTint(w, rng, 'grass');
      // 多色阶 + 亮度抖动
      const tone = rng.float(0, 1);
      const lum = rng.float(0.8, 1.18);
      if (tone < 0.15) {
        col[0] = col[0] * 1.14 + 0.016;
        col[1] = col[1] * 1.05;
        col[2] = col[2] * 0.74;
      } else if (tone > 0.86) {
        col[0] *= 0.82;
        col[1] *= 0.94;
        col[2] *= 1.07;
      }
      col[0] *= lum;
      col[1] *= lum;
      col[2] *= lum;
      // 草甸局部偏黄绿 / 干草
      if (w.meadow > 0.4 && patch > 0.62) {
        col[0] *= 1.06;
        col[2] *= 0.86;
      }
      // 水边湿润草毯
      const wetK = clamp(clamp(1 - (info.dist - edge) / 8.0, 0, 1) + clamp(1 - (pm.r - pm.edge) / 8.5, 0, 1), 0, 1);
      if (wetK > 0.01) {
        col[0] *= 1 - 0.3 * wetK;
        col[1] *= 1 - 0.13 * wetK;
        col[2] *= 1 - 0.03 * wetK;
      }
      inst.add(x, z, makeMatrix(x, y, z, scale, scale * rng.float(0.72, 1.32), scale, rng.float(0, TAU), rng.float(-0.05, 0.05), rng.float(-0.05, 0.05)), tmpColor.setRGB(col[0], col[1], col[2]).clone());
      placed++;
      counts.grass++;
    }
    lod.add(inst.build(group, geo, mats.grassCard, { maxDist: 112, castShadow: false, receiveShadow: true, name: 'grass-carpet', farMaterial: mats.grassCardFar }));
  }

  // ---------------------------------------------------------------------
  // 地面落叶与枯草（贴地细节层，仅 LOD0 近景）
  // ---------------------------------------------------------------------
  {
    const litterMat = new THREE.MeshLambertMaterial({
      map: tex.singleLeaf,
      color: 0xffffff,
      alphaTest: 0.32,
      side: THREE.DoubleSide,
      vertexColors: true,
    });
    litterMat.name = 'deco-litter';
    applyWind(litterMat, {
      amp: 0.04,
      flutter: 0.014,
      leafShiver: 0,
      wave: false,
      stiff: 1.6,
      secondary: 0.25,
      wet: 0.2,
      leaf: true,
      translucency: 0.04,
      innerShade: 0,
    });
    const litterGeo = buildFallenLeafGeo(83);
    const leafCols: RGB[] = [
      [0.42, 0.2, 0.07],
      [0.52, 0.3, 0.08],
      [0.38, 0.17, 0.05],
      [0.3, 0.15, 0.06],
      [0.58, 0.38, 0.1],
      [0.33, 0.24, 0.08],
      [0.46, 0.26, 0.12],
    ];
    const litterInst = new ChunkInstancer('ground-litter', 64);
    let placed = 0;
    let tries = 0;
    while (placed < 2600 && tries < 36000) {
      tries++;
      const x = rng.float(-224, 224);
      const z = rng.float(-224, 224);
      if (Math.hypot(x, z) > 224) continue;
      const w = biomeWeights(x, z);
      const info = river.query(x, z);
      const edge = info.halfWidth * 1.05;
      if (info.dist < edge + 0.6) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 1.2) continue;
      if (z < -146 && z > -250 && Math.abs(x - streamCenterX(z)) < 6.2) continue;
      if (onCliffFace(x, z)) continue;
      const nearRiver = info.dist < edge + 12 ? 1 - smoothstep(edge + 1, edge + 12, info.dist) : 0;
      let density = w.deep * 0.72 + w.ancient * 0.95 + w.jungle * 0.62 + w.valley * 0.3 + w.meadow * 0.28 + w.falls * 0.25 + nearRiver * 0.34 + 0.03;
      const patch = fbm(x * 0.07 + 1.9, z * 0.07 - 6.4, 2, 4201);
      density *= 0.2 + 1.5 * smoothstep(0.34, 0.74, patch);
      if (slopeAt(x, z) > 0.75) continue;
      if (rng.float(0, 1) > clamp(density, 0, 0.9)) continue;
      const s = rng.float(0.75, 1.5);
      const y = heightAt(x, z) + 0.012;
      const base = leafCols[Math.floor(rng.float(0, leafCols.length)) % leafCols.length];
      const l = rng.float(0.8, 1.25);
      const wetK = clamp(1 - (info.dist - edge) / 6.5, 0, 1);
      const dk = 1 - 0.25 * wetK;
      tmpColor.setRGB(base[0] * l * dk, base[1] * l * dk, base[2] * l * dk);
      litterInst.add(x, z, makeMatrix(x, y, z, s, 1, s, rng.float(0, TAU), rng.float(-0.08, 0.08), rng.float(-0.08, 0.08)), tmpColor.clone());
      placed++;
    }
    lod.add(litterInst.build(group, litterGeo, litterMat, { maxDist: 66, castShadow: false, receiveShadow: true, name: 'ground-litter' }));

    // 枯草：草甸 / 古树 / 河谷边缘的枯黄草簇
    const dryInst = new ChunkInstancer('dry-grass', 64);
    const dryGeo = buildGrassTuftGeo(71, 5, 0.16, 0.4, false, { bladeW: 1.0, dryBias: 0.62, lum: 0.92 });
    let dryPlaced = 0;
    tries = 0;
    while (dryPlaced < 1300 && tries < 19000) {
      tries++;
      const x = rng.float(-222, 222);
      const z = rng.float(-222, 222);
      if (Math.hypot(x, z) > 222) continue;
      const w = biomeWeights(x, z);
      const info = river.query(x, z);
      const edge = info.halfWidth * 1.05;
      if (info.dist < edge + 0.5) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 1.0) continue;
      if (z < -146 && z > -250 && Math.abs(x - streamCenterX(z)) < 6.0) continue;
      if (onCliffFace(x, z)) continue;
      const nearRiver = info.dist < edge + 9 ? 1 - smoothstep(edge + 0.8, edge + 9, info.dist) : 0;
      let density = w.meadow * 0.42 + w.valley * 0.4 + w.ancient * 0.42 + w.falls * 0.25 + w.deep * 0.16 + w.jungle * 0.12 + nearRiver * 0.3 + 0.02;
      const patch = fbm(x * 0.085 - 5.3, z * 0.085 + 2.7, 2, 4303);
      density *= 0.05 + 1.9 * smoothstep(0.52, 0.82, patch);
      if (slopeAt(x, z) > 0.7) continue;
      if (rng.float(0, 1) > clamp(density, 0, 0.75)) continue;
      const s = rng.float(0.7, 1.25);
      const y = heightAt(x, z) - 0.03;
      const l = rng.float(0.8, 1.15);
      tmpColor.setRGB(0.8 * l, 0.66 * l, 0.44 * l);
      dryInst.add(x, z, makeMatrix(x, y, z, s, s * rng.float(0.8, 1.2), s, rng.float(0, TAU), rng.float(-0.06, 0.06), rng.float(-0.06, 0.06)), tmpColor.clone());
      dryPlaced++;
    }
    lod.add(dryInst.build(group, dryGeo, mats.grass, { maxDist: 68, castShadow: false, receiveShadow: true, name: 'dry-grass' }));
  }

  // ---------------------------------------------------------------------
  // 野花
  // ---------------------------------------------------------------------
  {
    const flowerDefs: {
      name: string;
      geo: THREE.BufferGeometry;
      target: number;
      weight: (w: BiomeWeights, nearRiver: number, pm: ReturnType<typeof poolMetric>, infoDist: number) => number;
      patchSeed: number;
    }[] = [
      {
        name: 'daisy',
        geo: buildFlowerGeo({ seed: 71, petals: 10, petalLen: 0.085, petalWid: 0.03, petalColor: [0.86, 0.86, 0.82], petalTip: [1.0, 1.0, 0.97], centerColor: [0.95, 0.7, 0.12], height: 0.44, blossoms: 5, tilt: 0.06, leafCount: 3 }),
        target: 900,
        weight: (w) => w.meadow * 0.95 + w.deep * 0.12 + w.valley * 0.3 + w.ancient * 0.12 + w.falls * 0.12 + 0.03,
        patchSeed: 11,
      },
      {
        name: 'buttercup',
        geo: buildFlowerGeo({ seed: 83, petals: 5, petalLen: 0.072, petalWid: 0.048, petalColor: [0.95, 0.72, 0.06], petalTip: [1.0, 0.88, 0.22], centerColor: [0.8, 0.48, 0.03], height: 0.38, blossoms: 5, tilt: 0.16, leafCount: 4 }),
        target: 800,
        weight: (w) => w.meadow * 0.85 + w.valley * 0.25 + w.deep * 0.08 + w.falls * 0.12 + 0.03,
        patchSeed: 23,
      },
      {
        name: 'poppy',
        geo: buildFlowerGeo({ seed: 97, petals: 4, petalLen: 0.125, petalWid: 0.1, petalColor: [0.82, 0.12, 0.045], petalTip: [0.97, 0.28, 0.05], centerColor: [0.07, 0.045, 0.035], height: 0.62, blossoms: 3, tilt: 0.1, leafCount: 3 }),
        target: 620,
        weight: (w) => w.meadow * 0.48 + w.valley * 0.16 + w.ancient * 0.16 + w.falls * 0.12 + w.deep * 0.06 + 0.015,
        patchSeed: 37,
      },
      {
        name: 'bluebell',
        geo: buildFlowerGeo({ seed: 109, petals: 5, petalLen: 0.068, petalWid: 0.04, petalColor: [0.24, 0.32, 0.86], petalTip: [0.46, 0.54, 1.0], centerColor: [0.88, 0.84, 0.52], height: 0.54, blossoms: 5, tilt: 0.28, leafCount: 3 }),
        target: 720,
        weight: (w) => w.deep * 0.72 + w.ancient * 0.42 + w.jungle * 0.16 + w.valley * 0.14 + w.meadow * 0.06 + 0.01,
        patchSeed: 41,
      },
      {
        name: 'lupine',
        geo: buildLupineGeo(127, [0.48, 0.2, 0.78], [0.74, 0.36, 0.95], 0.78, 3),
        target: 560,
        weight: (w) => w.meadow * 0.36 + w.deep * 0.26 + w.ancient * 0.25 + w.falls * 0.22 + w.valley * 0.2 + w.jungle * 0.05 + 0.015,
        patchSeed: 53,
      },
      {
        name: 'mallow',
        geo: buildLupineGeo(139, [0.86, 0.28, 0.42], [0.98, 0.6, 0.68], 0.66, 2),
        target: 480,
        weight: (w) => w.jungle * 0.45 + w.ancient * 0.3 + w.falls * 0.25 + w.meadow * 0.2 + w.deep * 0.12 + 0.012,
        patchSeed: 67,
      },
    ];
    for (const def of flowerDefs) {
      const inst = new ChunkInstancer(`flowers-${def.name}`, 60);
      let placed = 0;
      let tries = 0;
      while (placed < def.target && tries < 14000) {
        tries++;
        const x = rng.float(-222, 222);
        const z = rng.float(-222, 222);
        if (Math.hypot(x, z) > 222) continue;
        const w = biomeWeights(x, z);
        const info = river.query(x, z);
        const edge = info.halfWidth * 1.05;
        if (info.dist < edge + 0.7) continue;
        const pm = poolMetric(x, z);
        if (pm.r < pm.edge + 1.4) continue;
        if (z < -146 && z > -250 && Math.abs(x - streamCenterX(z)) < 6.5) continue;
        if (onCliffFace(x, z)) continue;
        if (nearSpawn(x, z, 3.5)) continue;
        const nearRiver = info.dist < edge + 16 ? 1 - smoothstep(edge + 1, edge + 16, info.dist) : 0;
        let density = def.weight(w, nearRiver, pm, info.dist);
        if (density <= 0.02) continue;
        if (slopeAt(x, z) > 0.75) continue;
        const patch = fbm(x * 0.05 + def.patchSeed * 3.7, z * 0.05 - def.patchSeed * 1.3, 2, 2000 + def.patchSeed);
        density *= 0.15 + 1.55 * smoothstep(0.3, 0.72, patch);
        if (w.meadow > 0.45) density *= 1.25;
        density = clamp(density, 0, 0.92);
        if (rng.float(0, 1) > density) continue;
        const scale = rng.float(0.8, 1.32);
        const y = heightAt(x, z) - 0.02;
        const l = rng.float(0.88, 1.1);
        // 水边花朵略微压暗，与湿润草地协调
        const wetK = clamp(clamp(1 - (info.dist - edge) / 7.0, 0, 1) + clamp(1 - (pm.r - pm.edge) / 7.5, 0, 1), 0, 1);
        const dk = 1 - 0.16 * wetK;
        inst.add(x, z, makeMatrix(x, y, z, scale, scale * rng.float(0.9, 1.12), scale, rng.float(0, TAU)), tmpColor.setRGB(l * dk, l * dk, l * rng.float(0.94, 1.02) * dk).clone());
        placed++;
        counts.flowers++;
      }
      const recs = inst.build(group, def.geo, mats.flower, { maxDist: 96, castShadow: false, receiveShadow: true, name: `flowers-${def.name}` });
      lod.add(recs);
    }
  }

  // ---------------------------------------------------------------------
  // 蕨类
  // ---------------------------------------------------------------------
  {
    const fernDefs = [
      { geo: buildFernGeo(151, 6, 0.72, 1.02, 0.84), name: 'fern-a', target: 860 },
      { geo: buildFernGeo(163, 7, 0.85, 1.2, 0.72), name: 'fern-b', target: 740 },
    ];
    const insts = fernDefs.map((d) => new ChunkInstancer(d.name, 64));
    const got = [0, 0];
    let tries = 0;
    while (got[0] + got[1] < 1950 && tries < 18000) {
      tries++;
      const x = rng.float(-224, 224);
      const z = rng.float(-224, 224);
      if (Math.hypot(x, z) > 224) continue;
      const w = biomeWeights(x, z);
      const info = river.query(x, z);
      const edge = info.halfWidth * 1.05;
      if (info.dist < edge + 0.75) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 1.2) continue;
      if (z < -146 && z > -250 && Math.abs(x - streamCenterX(z)) < 6.0) continue;
      if (nearSpawn(x, z, 4.5)) continue;
      if (onCliffFace(x, z)) continue;
      const nearRiver = info.dist < edge + 11 ? 1 - smoothstep(edge + 0.8, edge + 11, info.dist) : 0;
      const fallsNear = pm.r < pm.edge + 14 ? 1 - smoothstep(pm.edge + 2, pm.edge + 14, pm.r) : 0;
      let density =
        w.deep * 0.72 +
        w.jungle * 0.92 +
        w.ancient * 0.72 +
        w.falls * 0.72 +
        w.valley * 0.32 +
        w.meadow * 0.045 +
        nearRiver * 0.38 +
        fallsNear * 0.3 +
        0.02;
      const patch = fbm(x * 0.055 + 7.7, z * 0.055 - 3.3, 2, 3101);
      density *= 0.4 + 0.95 * patch;
      if (rng.float(0, 1) > clamp(density, 0, 0.94)) continue;
      if (slopeAt(x, z) > 1.15) continue;
      const vi = got[0] <= got[1] ? 0 : rng.chance(0.45) ? 0 : 1;
      if (got[vi] >= fernDefs[vi].target) {
        if (got[1 - vi] >= fernDefs[1 - vi].target) continue;
      }
      const realVi = got[vi] >= fernDefs[vi].target ? 1 - vi : vi;
      const scale = rng.float(0.72, 1.38) * (1 + w.jungle * 0.22 + w.deep * 0.1 + fallsNear * 0.1);
      const y = heightAt(x, z) - 0.03;
      const col = biomeTint(w, rng, 'fern');
      insts[realVi].add(x, z, makeMatrix(x, y, z, scale, scale * rng.float(0.85, 1.2), scale, rng.float(0, TAU)), tmpColor.setRGB(col[0], col[1], col[2]).clone());
      got[realVi]++;
      counts.ferns++;
    }
    insts.forEach((inst, i) => {
      lod.add(inst.build(group, fernDefs[i].geo, mats.fern, { maxDist: 122, castShadow: false, receiveShadow: true, name: fernDefs[i].name }));
    });
  }

  // ---------------------------------------------------------------------
  // 灌木
  // ---------------------------------------------------------------------
  {
    const bushGeos = [buildBushGeo(181, 9), buildBushGeo(193, 11)];
    const instOak = [new ChunkInstancer('bush-oak-a', 68), new ChunkInstancer('bush-oak-b', 68)];
    const instBroad = [new ChunkInstancer('bush-broad-a', 68), new ChunkInstancer('bush-broad-b', 68)];
    let placed = 0;
    let tries = 0;
    while (placed < 520 && tries < 10000) {
      tries++;
      const x = rng.float(-224, 224);
      const z = rng.float(-224, 224);
      if (Math.hypot(x, z) > 224) continue;
      const w = biomeWeights(x, z);
      const info = river.query(x, z);
      const edge = info.halfWidth * 1.05;
      if (info.dist < edge + 1.6) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 2.4) continue;
      if (z < -146 && z > -250 && Math.abs(x - streamCenterX(z)) < 7.5) continue;
      if (nearSpawn(x, z, 5.5)) continue;
      if (onCliffFace(x, z)) continue;
      if (Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z) < 12) continue;
      const nearRiver = info.dist < edge + 14 ? 1 - smoothstep(edge + 1.5, edge + 14, info.dist) : 0;
      const fallsNear = pm.r < pm.edge + 16 ? 1 - smoothstep(pm.edge + 2.5, pm.edge + 16, pm.r) : 0;
      let density =
        w.deep * 0.5 + w.jungle * 0.85 + w.ancient * 0.46 + w.valley * 0.33 + w.falls * 0.42 + w.meadow * 0.13 + nearRiver * 0.3 + fallsNear * 0.2 + 0.012;
      const patch = fbm(x * 0.05 - 4.1, z * 0.05 + 9.2, 2, 3701);
      density *= 0.4 + 0.9 * patch;
      if (rng.float(0, 1) > clamp(density, 0, 0.92)) continue;
      if (slopeAt(x, z) > 0.95) continue;
      if (colliders.blocked(x, z, 1.15)) continue;
      const scale = rng.float(0.6, 1.25) * (1 + w.jungle * 0.15 + w.ancient * 0.08);
      const y = heightAt(x, z) - 0.05;
      const col = biomeTint(w, rng, 'bush');
      const useBroad = w.jungle + fallsNear * 0.4 > 0.42 && rng.chance(0.72);
      const vi = rng.int(0, 1);
      const mat = makeMatrix(x, y, z, scale, scale * rng.float(0.85, 1.2), scale, rng.float(0, TAU));
      (useBroad ? instBroad : instOak)[vi].add(x, z, mat, tmpColor.setRGB(col[0], col[1], col[2]).clone());
      placed++;
      counts.bushes++;
    }
    instOak.forEach((inst, i) => {
      lod.add(inst.build(group, bushGeos[i], mats.bushLeaf, { maxDist: 140, castShadow: true, receiveShadow: true, name: `bush-oak-${i}` }));
    });
    instBroad.forEach((inst, i) => {
      lod.add(inst.build(group, bushGeos[i], mats.broadLeaf, { maxDist: 140, castShadow: true, receiveShadow: true, name: `bush-broad-${i}` }));
    });
  }

  // ---------------------------------------------------------------------
  // 芦苇
  // ---------------------------------------------------------------------
  {
    const reeds = new ChunkInstancer('reeds', 60);
    // 河岸
    for (let k = 0; k < 760; k++) {
      const t = rng.float(0.015, 0.985);
      const s = river.sample(t);
      const side = rng.chance(0.5) ? 1 : -1;
      const edge = s.w * 1.05;
      // 集中在近岸浅水与岸边
      const off = side * (edge * rng.float(0.78, 1.0) + Math.pow(rng.float(0, 1), 1.4) * 3.0);
      const x = s.x + s.tz * off + rng.float(-0.6, 0.6);
      const z = s.z - s.tx * off + rng.float(-0.6, 0.6);
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 1.5) continue;
      if (nearSpawn(x, z, 3.2)) continue;
      if (colliders.blocked(x, z, 0.35)) continue;
      const h = heightAt(x, z);
      const scale = rng.float(0.7, 1.28);
      const l = rng.float(0.86, 1.08);
      reeds.add(x, z, makeMatrix(x, h - 0.04, z, scale, scale * rng.float(0.85, 1.18), scale, rng.float(0, TAU)), tmpColor.setRGB(l * 0.98, l, l * 0.82).clone());
      counts.reeds++;
    }
    // 水潭岸边（避开瀑布正下方与南侧出口）
    for (let k = 0; k < 320; k++) {
      const a = rng.float(0, TAU);
      // 南侧河流出口与北侧瀑布脚下少放
      if (Math.sin(a) > 0.55 && Math.abs(Math.cos(a)) < 0.6) continue;
      if (Math.sin(a) < -0.72) continue;
      const edge = poolMetric(POOL.x + Math.cos(a) * 10, POOL.z + Math.sin(a) * 10).edge;
      const rr = edge * rng.float(0.86, 1.0) + Math.pow(rng.float(0, 1), 1.5) * 2.8;
      const x = POOL.x + Math.cos(a) * rr;
      const z = POOL.z + Math.sin(a) * rr;
      if (rng.chance(0.35)) continue;
      if (nearSpawn(x, z, 4)) continue;
      if (colliders.blocked(x, z, 0.4)) continue;
      const h = heightAt(x, z);
      const scale = rng.float(0.75, 1.3);
      const l = rng.float(0.86, 1.08);
      reeds.add(x, z, makeMatrix(x, h - 0.04, z, scale, scale * rng.float(0.85, 1.15), scale, rng.float(0, TAU)), tmpColor.setRGB(l * 0.96, l, l * 0.8).clone());
      counts.reeds++;
    }
    const recs = reeds.build(group, buildReedGeo(211), mats.reeds, { maxDist: 132, castShadow: false, receiveShadow: true, name: 'reeds' });
    lod.add(recs);
  }

  // ---------------------------------------------------------------------
  // 芭蕉与大型阔叶植物
  // ---------------------------------------------------------------------
  {
    const defs = [
      { leaf: buildBananaLeafGeo(223, 6, 2.1, 2.8), stem: buildBananaStemGeo(223), name: 'banana-a' },
      { leaf: buildBananaLeafGeo(229, 7, 1.7, 2.35), stem: buildBananaStemGeo(229), name: 'banana-b' },
    ];
    const leafInst = defs.map((d) => new ChunkInstancer(`${d.name}-leafs`, 64));
    const stemInst = defs.map((d) => new ChunkInstancer(`${d.name}-stems`, 64));
    let placed = 0;
    let tries = 0;
    while (placed < 300 && tries < 9000) {
      tries++;
      const x = rng.float(-222, 222);
      const z = rng.float(-222, 222);
      if (Math.hypot(x, z) > 222) continue;
      const w = biomeWeights(x, z);
      const info = river.query(x, z);
      const edge = info.halfWidth * 1.05;
      if (info.dist < edge + 1.4) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 2.0) continue;
      if (z < -146 && z > -250 && Math.abs(x - streamCenterX(z)) < 7.5) continue;
      if (nearSpawn(x, z, 6.5)) continue;
      if (onCliffFace(x, z)) continue;
      if (Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z) < 17) continue;
      const nearRiver = info.dist < edge + 12 ? 1 - smoothstep(edge + 1.4, edge + 12, info.dist) : 0;
      const fallsNear = pm.r < pm.edge + 17 ? 1 - smoothstep(pm.edge + 2.2, pm.edge + 17, pm.r) : 0;
      let density =
        w.jungle * 0.98 + w.deep * 0.22 + w.falls * 0.38 + w.ancient * 0.28 + w.valley * 0.04 + w.meadow * 0.012 + nearRiver * 0.22 + fallsNear * 0.28 + 0.004;
      const patch = fbm(x * 0.06 + 1.1, z * 0.06 + 5.5, 2, 4301);
      density *= 0.35 + 1.0 * patch;
      if (rng.float(0, 1) > clamp(density, 0, 0.95)) continue;
      if (slopeAt(x, z) > 0.85) continue;
      if (colliders.blocked(x, z, 1.3)) continue;
      const vi = rng.int(0, 1);
      const large = rng.chance(0.72);
      const scale = large ? rng.float(0.85, 1.36) * (1 + w.jungle * 0.14) : rng.float(0.42, 0.62);
      const y = heightAt(x, z) - 0.06;
      const tint = biomeTint(w, rng, 'broad');
      const col = tmpColor.setRGB(tint[0], tint[1] * (large ? 1 : 1.05), tint[2]).clone();
      const mat = makeMatrix(x, y, z, scale * rng.float(0.9, 1.1), scale * rng.float(0.9, 1.15), scale * rng.float(0.9, 1.1), rng.float(0, TAU), rng.float(-0.05, 0.05), rng.float(-0.05, 0.05));
      leafInst[vi].add(x, z, mat, col);
      stemInst[vi].add(x, z, mat, col);
      placed++;
      counts.banana++;
    }
    defs.forEach((d, i) => {
      lod.add(leafInst[i].build(group, d.leaf, mats.banana, { maxDist: 175, castShadow: true, receiveShadow: true, name: `${d.name}-leafs` }));
      lod.add(stemInst[i].build(group, d.stem, mats.bamboo, { maxDist: 175, castShadow: true, receiveShadow: true, name: `${d.name}-stems` }));
    });
  }

  // ---------------------------------------------------------------------
  // 竹林
  // ---------------------------------------------------------------------
  {
    const defs = [
      { h: 10.5, seed: 241, stalk: null as unknown as THREE.BufferGeometry, leaves: null as unknown as THREE.BufferGeometry },
      { h: 13.0, seed: 251, stalk: null as unknown as THREE.BufferGeometry, leaves: null as unknown as THREE.BufferGeometry },
      { h: 15.5, seed: 263, stalk: null as unknown as THREE.BufferGeometry, leaves: null as unknown as THREE.BufferGeometry },
    ];
    defs.forEach((d) => {
      const r = new RNG(d.seed + 5);
      const bend = r.float(0.25, 0.7);
      const bendA = r.float(0, TAU);
      d.stalk = buildBambooStalkGeo(d.seed, d.h);
      d.leaves = buildBambooLeavesGeo(d.seed + 1, d.h, bend, bendA);
    });
    const stalkInst = defs.map((d) => new ChunkInstancer(`bamboo-stalk-${d.seed}`, 64));
    const leafInst = defs.map((d) => new ChunkInstancer(`bamboo-leaf-${d.seed}`, 64));

    // 寻找丛林中的竹丛中心
    const clusterCenters: [number, number][] = [];
    let tries = 0;
    while (clusterCenters.length < 16 && tries < 3000) {
      tries++;
      const x = rng.float(56, 185);
      const z = rng.float(-30, 100);
      const w = biomeWeights(x, z);
      if (w.jungle < 0.38) continue;
      if (waterBlocked(x, z, 3.5)) continue;
      if (nearSpawn(x, z, 14)) continue;
      if (Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z) < 18) continue;
      if (onCliffFace(x, z)) continue;
      if (slopeAt(x, z) > 0.85) continue;
      if (colliders.blocked(x, z, 3.2)) continue;
      // 竹丛之间保持距离
      let ok = true;
      for (const c of clusterCenters) {
        if (Math.hypot(c[0] - x, c[1] - z) < 12) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      clusterCenters.push([x, z]);
    }
    // 深林边缘 / 瀑布周围少量竹丛
    const extraCenters: [number, number][] = [
      [34, -78],
      [-70, -96],
      [86, -18],
    ];
    for (const [ex, ez] of extraCenters) {
      if (!waterBlocked(ex, ez, 4) && !onCliffFace(ex, ez)) clusterCenters.push([ex, ez]);
    }
    for (const [cx, cz] of clusterCenters) {
      const count = rng.int(9, 15);
      for (let k = 0; k < count; k++) {
        const a = rng.float(0, TAU);
        const rr = Math.sqrt(rng.float(0, 1)) * 3.3;
        const x = cx + Math.cos(a) * rr;
        const z = cz + Math.sin(a) * rr;
        if (waterBlocked(x, z, 0.8)) continue;
        if (colliders.blocked(x, z, 0.4)) continue;
        const vi = rng.int(0, 2);
        const s = rng.float(0.72, 1.25);
        const y = heightAt(x, z) - 0.06;
        const l = rng.float(0.86, 1.06);
        const mat = makeMatrix(x, y, z, s, s * rng.float(0.88, 1.16), s, rng.float(0, TAU), rng.float(-0.05, 0.05), rng.float(-0.05, 0.05));
        const colS = tmpColor.setRGB(l * 0.95, l, l * 0.88).clone();
        stalkInst[vi].add(x, z, mat, colS);
        const lg = rng.float(0.78, 1.0);
        leafInst[vi].add(x, z, mat, tmpColor.setRGB(lg * 0.9, lg, lg * 0.8).clone());
        counts.bamboo++;
      }
    }
    defs.forEach((d, i) => {
      lod.add(stalkInst[i].build(group, d.stalk, mats.bamboo, { maxDist: 185, castShadow: true, receiveShadow: true, name: `bamboo-stalk-${i}` }));
      lod.add(leafInst[i].build(group, d.leaves, mats.bambooLeaf, { maxDist: 185, castShadow: true, receiveShadow: true, name: `bamboo-leaves-${i}` }));
    });
  }

  // ---------------------------------------------------------------------
  // 睡莲与荷花（水潭静水区）
  // ---------------------------------------------------------------------
  {
    const padInst = new ChunkInstancer('lily-pads', 64);
    const lotusInst = new ChunkInstancer('lotus', 64);
    const padGeo = buildLilyPadGeo(271);
    const lotusGeo = buildLotusGeo(277);
    let placed = 0;
    let tries = 0;
    while (placed < 46 && tries < 500) {
      tries++;
      const a = rng.float(0, TAU);
      // 避开瀑布落点附近与南侧急流出口
      if (Math.sin(a) < -0.55 && Math.abs(Math.cos(a) + 0.0) < 0.5) continue;
      if (Math.sin(a) > 0.62) continue;
      const rr = poolMetric(POOL.x + Math.cos(a) * 12, POOL.z + Math.sin(a) * 12).edge * rng.float(0.52, 0.84);
      const x = POOL.x + Math.cos(a) * rr;
      const z = POOL.z + Math.sin(a) * rr;
      // 确保在水里
      if (poolMetric(x, z).r > poolMetric(x, z).edge * 0.9) continue;
      const s = rng.float(0.8, 1.75);
      const y = POOL.waterY + 0.035 + rng.float(0, 0.02);
      const mat = makeMatrix(x, y, z, s, 1, s, rng.float(0, TAU));
      const l = rng.float(0.82, 1.05);
      padInst.add(x, z, mat, tmpColor.setRGB(l * 0.94, l, l * 0.82).clone());
      placed++;
      counts.lilyPads++;
      if (rng.chance(0.26)) {
        const ls = s * rng.float(0.75, 1.1);
        lotusInst.add(x, z, makeMatrix(x + rng.float(-0.25, 0.25), y + 0.02, z + rng.float(-0.25, 0.25), ls, ls, ls, rng.float(0, TAU)), tmpColor.setRGB(1, 1, 1).clone());
      }
    }
    const padRecs = padInst.build(group, padGeo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.45, metalness: 0, side: THREE.DoubleSide, envMapIntensity: 0.8, color: 0xffffff }), {
      maxDist: 320,
      castShadow: false,
      receiveShadow: true,
      layer: EFFECT_LAYER,
      renderOrder: 20,
      name: 'lily-pads',
    });
    const lotusRecs = lotusInst.build(group, lotusGeo, mats.flower, {
      maxDist: 320,
      castShadow: false,
      receiveShadow: true,
      layer: EFFECT_LAYER,
      renderOrder: 21,
      name: 'lotus',
    });
    lod.add(padRecs);
    lod.add(lotusRecs);
  }

  return {
    group,
    counts,
    update(cameraPos: THREE.Vector3, _elapsed: number) {
      lod.update(cameraPos);
    },
  };
}
