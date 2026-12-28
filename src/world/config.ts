import { clamp, lerp, smoothstep } from '../core/noise';

/** 世界尺度参数 */
export const WORLD = {
  size: 520,
  half: 260,
  playRadius: 214,
  terrainSegments: 216,
  seed: 20260214,
  /** 默认出生点：南部草甸边缘，面向西北方的瀑布与古树 */
  spawn: { x: 38, z: 144, yaw: 0.38, pitch: -0.01 },
  fogNear: 0.0,
};

/** 瀑布水潭 */
export const POOL = {
  x: -42,
  z: -116,
  radius: 17.5,
  waterY: 6.35,
};

/** 瀑布所在岩壁：给定 x 处的崖顶线 z 坐标（z 更小为崖顶内部） */
export function cliffLineZ(x: number): number {
  return -151 + 5.5 * Math.sin((x + 42) * 0.042) + 1.8 * Math.sin((x + 42) * 0.105) - 0.035 * (x + 42);
}

export const WATERFALL = {
  x: -42,
  width: 11.5,
  /** 由地形模块初始化后填入真实崖顶高度 */
  lipY: 31,
  lipZ: -150.2,
  baseZ: -132.6,
  streamStartZ: -246,
};

/** 生态区域定义（用于 UI、植被密度、提示） */
export type BiomeId = 'meadow' | 'deep' | 'jungle' | 'ancient' | 'valley' | 'falls' | 'river';

export interface BiomeWeights {
  meadow: number;
  deep: number;
  jungle: number;
  ancient: number;
  valley: number;
  falls: number;
}

export const BIOME_INFO: Record<BiomeId, { name: string; en: string; desc: string; color: string }> = {
  meadow: { name: '外围草甸', en: 'Sunlit Meadow', desc: '开阔草地与稀疏林木，风把野花吹成波浪', color: '#b9d36a' },
  deep: { name: '幽深密林', en: 'Deep Woods', desc: '高密度针阔混交林，苔藓与蕨类铺满林地', color: '#2f5d43' },
  river: { name: '蜿蜒河谷', en: 'Winding River', desc: '清浅的河水穿过鹅卵石浅滩与深潭', color: '#4aa6c9' },
  falls: { name: '飞瀑深潭', en: 'Cascade Pool', desc: '岩壁飞瀑倾泻而下，水雾中隐现彩虹', color: '#8fd3e8' },
  jungle: { name: '原始丛林', en: 'Primeval Jungle', desc: '芭蕉、翠竹与藤蔓交错的潮湿秘境', color: '#2b7a4b' },
  ancient: { name: '古树圣地', en: 'Elder Grove', desc: '参天古树盘根错节，树洞幽深如门', color: '#c6a15b' },
  valley: { name: '岩石山谷', en: 'Rocky Valley', desc: '起伏山丘与裸露岩壁，洞穴藏在山腹之中', color: '#9a9588' },
};

export const ANCIENT_TREE_POS = { x: -102, z: 30 };

export const REGION_CENTERS: Record<Exclude<BiomeId, 'river'>, { x: number; z: number }> = {
  meadow: { x: 30, z: 150 },
  deep: { x: 66, z: -62 },
  jungle: { x: 112, z: 34 },
  ancient: { x: -102, z: 30 },
  valley: { x: -118, z: -40 },
  falls: { x: -42, z: -136 },
};

function gauss(x: number, z: number, cx: number, cz: number, sx: number, sz: number): number {
  const dx = (x - cx) / sx;
  const dz = (z - cz) / sz;
  return Math.exp(-(dx * dx + dz * dz));
}

/** 计算某点各生态区域的权重（不做归一化，允许自然叠加） */
export function biomeWeights(x: number, z: number): BiomeWeights {
  return {
    meadow: gauss(x, z, 30, 150, 118, 82),
    deep: gauss(x, z, 66, -62, 86, 76),
    jungle: gauss(x, z, 112, 34, 66, 60),
    ancient: gauss(x, z, -102, 30, 42, 40),
    valley: gauss(x, z, -120, -45, 64, 116),
    falls: gauss(x, z, -42, -136, 36, 30),
  };
}

// ---------------------------------------------------------------------------
// 河流样条
// ---------------------------------------------------------------------------

interface RiverControl {
  x: number;
  z: number;
  w: number;
  d: number;
}

const RIVER_CONTROLS: RiverControl[] = [
  { x: -40, z: -103, w: 4.2, d: 1.8 },
  { x: -31, z: -87, w: 4.3, d: 1.6 },
  { x: -14, z: -69, w: 3.2, d: 0.95 },
  { x: 6, z: -55, w: 4.5, d: 1.9 },
  { x: 24, z: -35, w: 5.4, d: 2.6 },
  { x: 25, z: -11, w: 4.4, d: 1.5 },
  { x: 11, z: 10, w: 5.0, d: 2.2 },
  { x: -7, z: 33, w: 3.4, d: 1.05 },
  { x: -12, z: 59, w: 4.3, d: 1.8 },
  { x: -4, z: 85, w: 4.8, d: 2.2 },
  { x: 12, z: 110, w: 5.6, d: 2.4 },
  { x: 19, z: 138, w: 4.6, d: 1.75 },
  { x: 35, z: 164, w: 5.0, d: 2.1 },
  { x: 60, z: 190, w: 6.0, d: 2.4 },
  { x: 75, z: 236, w: 6.8, d: 2.5 },
  { x: 80, z: 292, w: 7.4, d: 2.6 },
];

export const RIVER_END_Y = 1.0;
export const RIVER_START_Y = POOL.waterY;

function catmull1D(p0: number, p1: number, p2: number, p3: number, t: number): number {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
}

function rawPathPoint(controls: RiverControl[], u: number): { x: number; z: number } {
  const n = controls.length - 1;
  const f = clamp(u, 0, 1) * n;
  const i = Math.min(Math.floor(f), n - 1);
  const t = f - i;
  const p0 = controls[Math.max(i - 1, 0)];
  const p1 = controls[i];
  const p2 = controls[i + 1];
  const p3 = controls[Math.min(i + 2, n)];
  return { x: catmull1D(p0.x, p1.x, p2.x, p3.x, t), z: catmull1D(p0.z, p1.z, p2.z, p3.z, t) };
}

function rawScalar(values: number[], u: number): number {
  const n = values.length - 1;
  const f = clamp(u, 0, 1) * n;
  const i = Math.min(Math.floor(f), n - 1);
  const t = f - i;
  return catmull1D(
    values[Math.max(i - 1, 0)],
    values[i],
    values[i + 1],
    values[Math.min(i + 2, n)],
    t,
  );
}

/** 河流水面高度：从水潭出口以零坡度平滑起步，随流程缓慢下降（与水潭水位在出口处连续） */
export function riverSurfaceY(t: number): number {
  return RIVER_START_Y - (RIVER_START_Y - RIVER_END_Y) * Math.pow(clamp(t, 0, 1), 1.42);
}

export interface RiverInfo {
  /** 最近点的弧长参数 [0,1] */
  t: number;
  /** 到河道中心线的水平距离 */
  dist: number;
  /** 水面半宽 */
  halfWidth: number;
  /** 水面高度 */
  surfaceY: number;
  /** 河道中心水深 */
  depth: number;
  /** 水面下的实际水深（<=0 表示在岸上） */
  waterDepth: number;
}

const ARC_COUNT = 220;
const FIELD_RES = 208;

class RiverSpline {
  readonly arcX = new Float32Array(ARC_COUNT);
  readonly arcZ = new Float32Array(ARC_COUNT);
  readonly arcW = new Float32Array(ARC_COUNT);
  readonly arcD = new Float32Array(ARC_COUNT);
  readonly arcTx = new Float32Array(ARC_COUNT);
  readonly arcTz = new Float32Array(ARC_COUNT);
  readonly arcY = new Float32Array(ARC_COUNT);
  readonly lengths = new Float32Array(ARC_COUNT);
  readonly totalLength: number;

  private fieldIdx: Float32Array;
  private fieldDist: Float32Array;

  constructor(private controls: RiverControl[]) {
    const RAW = 600;
    const rx = new Float32Array(RAW);
    const rz = new Float32Array(RAW);
    const rw = new Float32Array(RAW);
    const rd = new Float32Array(RAW);
    const rlen = new Float32Array(RAW);
    const ws = controls.map((c) => c.w);
    const ds = controls.map((c) => c.d);
    for (let i = 0; i < RAW; i++) {
      const u = i / (RAW - 1);
      const p = rawPathPoint(controls, u);
      rx[i] = p.x;
      rz[i] = p.z;
      rw[i] = rawScalar(ws, u);
      rd[i] = rawScalar(ds, u);
      if (i > 0) rlen[i] = rlen[i - 1] + Math.hypot(rx[i] - rx[i - 1], rz[i] - rz[i - 1]);
    }
    this.totalLength = rlen[RAW - 1];
    // 按弧长重采样
    let seg = 0;
    for (let i = 0; i < ARC_COUNT; i++) {
      const target = (this.totalLength * i) / (ARC_COUNT - 1);
      this.lengths[i] = target;
      while (seg < RAW - 2 && rlen[seg + 1] < target) seg++;
      const a = rlen[seg];
      const b = rlen[seg + 1];
      const k = b > a ? clamp((target - a) / (b - a), 0, 1) : 0;
      this.arcX[i] = lerp(rx[seg], rx[seg + 1], k);
      this.arcZ[i] = lerp(rz[seg], rz[seg + 1], k);
      this.arcW[i] = lerp(rw[seg], rw[seg + 1], k);
      this.arcD[i] = Math.max(0.8, lerp(rd[seg], rd[seg + 1], k));
      const t = i / (ARC_COUNT - 1);
      this.arcY[i] = riverSurfaceY(t);
    }
    // 切线与法线
    for (let i = 0; i < ARC_COUNT; i++) {
      const a = Math.max(i - 1, 0);
      const b = Math.min(i + 1, ARC_COUNT - 1);
      const dx = this.arcX[b] - this.arcX[a];
      const dz = this.arcZ[b] - this.arcZ[a];
      const l = Math.hypot(dx, dz) || 1;
      this.arcTx[i] = dx / l;
      this.arcTz[i] = dz / l;
    }
    // 距离场（粗网格 + 局部精确修正）
    this.fieldIdx = new Float32Array(FIELD_RES * FIELD_RES);
    this.fieldDist = new Float32Array(FIELD_RES * FIELD_RES);
    const cell = WORLD.size / (FIELD_RES - 1);
    for (let gz = 0; gz < FIELD_RES; gz++) {
      const z = -WORLD.half + gz * cell;
      for (let gx = 0; gx < FIELD_RES; gx++) {
        const x = -WORLD.half + gx * cell;
        let best = 1e18;
        let bi = 0;
        for (let i = 0; i < ARC_COUNT; i++) {
          const dx = x - this.arcX[i];
          const dz = z - this.arcZ[i];
          const d2 = dx * dx + dz * dz;
          if (d2 < best) {
            best = d2;
            bi = i;
          }
        }
        const k = gz * FIELD_RES + gx;
        this.fieldIdx[k] = bi;
        this.fieldDist[k] = Math.sqrt(best);
      }
    }
  }

  /** 粗采样最近弧长索引与距离 */
  private sampleField(x: number, z: number): { idx: number; dist: number } {
    const cell = WORLD.size / (FIELD_RES - 1);
    const fx = clamp((x + WORLD.half) / cell, 0, FIELD_RES - 1.001);
    const fz = clamp((z + WORLD.half) / cell, 0, FIELD_RES - 1.001);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const k00 = iz * FIELD_RES + ix;
    const k10 = k00 + 1;
    const k01 = k00 + FIELD_RES;
    const k11 = k01 + 1;
    const idx = lerp(lerp(this.fieldIdx[k00], this.fieldIdx[k10], tx), lerp(this.fieldIdx[k01], this.fieldIdx[k11], tx), tz);
    const dist = lerp(lerp(this.fieldDist[k00], this.fieldDist[k10], tx), lerp(this.fieldDist[k01], this.fieldDist[k11], tx), tz);
    return { idx, dist };
  }

  /** 精确查询最近河道点 */
  query(x: number, z: number): RiverInfo {
    const coarse = this.sampleField(x, z);
    // 远离河道时无需精确搜索
    let bestI = Math.round(coarse.idx);
    let bestD2 = 1e18;
    if (coarse.dist < 70) {
      const from = Math.max(0, bestI - 5);
      const to = Math.min(ARC_COUNT - 1, bestI + 5);
      for (let i = from; i <= to; i++) {
        const dx = x - this.arcX[i];
        const dz = z - this.arcZ[i];
        const d2 = dx * dx + dz * dz;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestI = i;
        }
      }
    } else {
      bestI = clamp(bestI, 0, ARC_COUNT - 1);
      const dx = x - this.arcX[bestI];
      const dz = z - this.arcZ[bestI];
      bestD2 = dx * dx + dz * dz;
    }
    // 在相邻线段上投影，得到连续 t 和精确距离
    let t = bestI / (ARC_COUNT - 1);
    let dist = Math.sqrt(bestD2);
    for (let s = Math.max(bestI - 1, 0); s <= Math.min(bestI, ARC_COUNT - 2); s++) {
      const ax = this.arcX[s];
      const az = this.arcZ[s];
      const bx = this.arcX[s + 1];
      const bz = this.arcZ[s + 1];
      const vx = bx - ax;
      const vz = bz - az;
      const l2 = vx * vx + vz * vz || 1;
      const k = clamp(((x - ax) * vx + (z - az) * vz) / l2, 0, 1);
      const px = ax + vx * k;
      const pz = az + vz * k;
      const d = Math.hypot(x - px, z - pz);
      if (d < dist) {
        dist = d;
        t = (s + k) / (ARC_COUNT - 1);
      }
    }
    const fi = t * (ARC_COUNT - 1);
    const i0 = Math.min(Math.floor(fi), ARC_COUNT - 2);
    const f = fi - i0;
    const halfWidth = lerp(this.arcW[i0], this.arcW[i0 + 1], f);
    const surfaceY = lerp(this.arcY[i0], this.arcY[i0 + 1], f);
    const depth = lerp(this.arcD[i0], this.arcD[i0 + 1], f);
    const edge = halfWidth * 1.05 + 0.05;
    const waterDepth = dist < edge ? depth * (1 - (dist / edge) * (dist / edge)) : -1;
    return { t, dist, halfWidth, surfaceY, depth, waterDepth };
  }

  /** 按弧长参数插值 */
  sample(t: number) {
    const fi = clamp(t, 0, 1) * (ARC_COUNT - 1);
    const i0 = Math.min(Math.floor(fi), ARC_COUNT - 2);
    const f = fi - i0;
    return {
      x: lerp(this.arcX[i0], this.arcX[i0 + 1], f),
      z: lerp(this.arcZ[i0], this.arcZ[i0 + 1], f),
      w: lerp(this.arcW[i0], this.arcW[i0 + 1], f),
      d: lerp(this.arcD[i0], this.arcD[i0 + 1], f),
      y: lerp(this.arcY[i0], this.arcY[i0 + 1], f),
      tx: lerp(this.arcTx[i0], this.arcTx[i0 + 1], f),
      tz: lerp(this.arcTz[i0], this.arcTz[i0 + 1], f),
    };
  }

  /** 查找离某点最近的弧长参数（用于把物体放到河中/河岸） */
  nearestT(x: number, z: number): number {
    return this.query(x, z).t;
  }
}

export const river = new RiverSpline(RIVER_CONTROLS);

/** 点到水潭（含不规则边界）的归一化距离，<1 为水潭内部 */
export function poolRadiusAt(angle: number): number {
  return POOL.radius * (1 + 0.1 * Math.sin(angle * 3 + 0.7) + 0.06 * Math.sin(angle * 5 - 1.1));
}

export function poolMetric(x: number, z: number): { r: number; edge: number; dx: number; dz: number } {
  const dx = x - POOL.x;
  const dz = z - POOL.z;
  const dist = Math.hypot(dx, dz);
  const edge = poolRadiusAt(Math.atan2(dz, dx)) * (1 + 0.06 * Math.sin(dist * 0.7));
  return { r: dist, edge, dx, dz };
}

/** 当前坐标所处生态区域（用于 HUD 与发现提示） */
export function regionAt(x: number, z: number): { id: BiomeId; distanceToWater: number } {
  const info = river.query(x, z);
  const pm = poolMetric(x, z);
  const inPool = pm.r < pm.edge + 2.5;
  const inRiver = info.dist < info.halfWidth + 3.5;
  const w = biomeWeights(x, z);
  if (inPool || (x > -75 && x < -8 && z > -150 && z < -125)) {
    return { id: 'falls', distanceToWater: inPool ? 0 : Math.min(info.dist - info.halfWidth, 5) };
  }
  if (inRiver) return { id: 'river', distanceToWater: Math.max(0, info.dist - info.halfWidth) };
  if (z < cliffLineZ(x) - 2) return { id: 'falls', distanceToWater: 10 };
  let best: BiomeId = 'meadow';
  let bestW = 0.22;
  (Object.keys(w) as (keyof BiomeWeights)[]).forEach((k) => {
    const wk = w[k];
    if (wk > bestW) {
      bestW = wk;
      best = k as BiomeId;
    }
  });
  return { id: best, distanceToWater: Math.max(0, info.dist - info.halfWidth) };
}
