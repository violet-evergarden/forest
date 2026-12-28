import { clamp, fbm, lerp, ridged, smoothstep } from '../core/noise';
import {
  ANCIENT_TREE_POS,
  POOL,
  WATERFALL,
  biomeWeights,
  cliffLineZ,
  poolMetric,
  river,
  type BiomeWeights,
} from './config';

/** 高原溪流中心线（上游 → 瀑布崖口） */
export function streamCenterX(z: number): number {
  const s = z + 151;
  return WATERFALL.x + 3.2 * Math.sin(s * 0.07) + 1.3 * Math.sin(s * 0.19);
}

/** 高原溪流水面高度：最终略高于崖口 */
export function streamSurfaceY(z: number): number {
  return WATERFALL.lipY + (-151 - z) * 0.022;
}

function baseRolling(x: number, z: number): number {
  const n1 = fbm(x * 0.0082 + 3.1, z * 0.0082 - 1.7, 4, 11);
  const n2 = fbm(x * 0.026 - 4.3, z * 0.026 + 2.2, 3, 23);
  const n3 = fbm(x * 0.07 + 1.1, z * 0.07 - 8.4, 2, 37);
  const n4 = fbm(x * 0.13 + 9.3, z * 0.13 - 4.1, 2, 39);
  return 4.1 + (n1 - 0.5) * 8.8 + (n2 - 0.5) * 2.2 + (n3 - 0.5) * 0.6 + (n4 - 0.5) * 0.85;
}

/** 未受河流/水潭/溪流切割的原始地形高度（不含高原附加） */
function landformHeight(x: number, z: number, w: BiomeWeights): number {
  let y = baseRolling(x, z);

  // 山谷区域：山脊与起伏山丘
  if (w.valley > 0.015) {
    const r = ridged(x * 0.015 + 2.3, z * 0.015 - 1.1, 4, 41);
    const r2 = ridged(x * 0.034 - 5.2, z * 0.034 + 3.8, 3, 47);
    const hills = (fbm(x * 0.02 + 7.7, z * 0.02 - 3.1, 3, 53) - 0.45) * 5.5;
    y += w.valley * (Math.pow(r, 1.35) * 15.5 + r2 * 3.2 + hills);
  }

  // 深林：略微抬升的台地
  if (w.deep > 0.015) {
    y += w.deep * (1.7 + (fbm(x * 0.024, z * 0.024, 2, 59) - 0.5) * 2.2);
  }

  // 原始丛林：低洼湿润的盆地
  if (w.jungle > 0.015) {
    y -= w.jungle * (1.5 + (fbm(x * 0.03 + 2, z * 0.03 + 9, 2, 61) - 0.5) * 1.4);
  }

  // 古树圣地：隆起的树丘
  {
    const dx = x - ANCIENT_TREE_POS.x;
    const dz = z - ANCIENT_TREE_POS.z;
    const d = Math.hypot(dx, dz);
    const mound = Math.exp(-(d * d) / (24 * 24));
    const plateau = Math.exp(-(d * d) / (42 * 42));
    y += mound * 3.6 + plateau * 1.2;
  }

  // 草甸：更柔和的起伏
  if (w.meadow > 0.015) {
    y += w.meadow * (fbm(x * 0.021 + 4.4, z * 0.021 - 2.6, 2, 67) - 0.5) * 2.0;
  }

  return y;
}

function rimHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const rim = smoothstep(198, 258, r);
  if (rim <= 0) return 0;
  const rn = ridged(x * 0.013 + 5.1, z * 0.013 - 3.7, 4, 77);
  const ang = Math.atan2(z, x);
  return Math.pow(rim, 1.55) * (32 + rn * 46 + 9 * Math.sin(ang * 3 + 1.2) + 5 * Math.sin(ang * 7 - 0.4));
}

function plateauFactor(x: number, z: number): number {
  const cz = cliffLineZ(x);
  return 1 - smoothstep(cz + 1.0, cz + 11.0, z);
}

function plateauHeight(x: number, z: number): number {
  const top = 25.5 + 2.4 * Math.sin(x * 0.024 + 0.7) + 2.2 * (fbm(x * 0.021, z * 0.021, 3, 93) - 0.5);
  const rolling = (fbm(x * 0.012 + 1.9, z * 0.012 - 6.2, 4, 101) - 0.42) * 8.5;
  const rise = smoothstep(-158, -205, z) * 9.5;
  return top + rolling + rise;
}

/** 不含河流/水潭/溪流雕刻的完整地形（含高原与外围群山） */
function rawTerrainHeight(x: number, z: number, w?: BiomeWeights): number {
  const weights = w ?? biomeWeights(x, z);
  let y = landformHeight(x, z, weights);
  const pf = plateauFactor(x, z);
  if (pf > 0.0001) {
    y += pf * plateauHeight(x, z);
  }
  y += rimHeight(x, z);
  return y;
}

// 初始化瀑布崖口高度（在溪流与河流雕刻之前计算）
WATERFALL.lipY = rawTerrainHeight(WATERFALL.x, -151.4);
WATERFALL.lipZ = -151.0;

/** 水潭雕刻 */
function carvePool(x: number, z: number, y: number): number {
  const pm = poolMetric(x, z);
  const r = pm.r;
  const edge = pm.edge;
  if (r > edge + 19) return y;
  const surf = POOL.waterY;
  const bnoise = (fbm(x * 0.3 + 5.1, z * 0.3 - 2.2, 2, 109) - 0.5) * 0.32;
  let poolY: number;
  if (r <= edge) {
    const u = r / edge;
    poolY = surf - 1.0 - 2.7 * (1 - u * u) + bnoise * (1 - u * 0.7);
  } else {
    const e = r - edge;
    poolY =
      surf -
      1.0 +
      0.62 * smoothstep(0, 2.0, e) +
      e * 0.16 +
      1.3 * smoothstep(2.0, 13.0, e) +
      bnoise * 0.3;
  }
  // 水潭雕刻的过渡带只作用于潭边低地：对高出水面数米以上的崖壁 / 台地不再向下拉扯，
  // 避免潭缘混合半径波及崖口顶部把岸边地形压低到水面以下
  let blend = 1 - smoothstep(edge + 4, edge + 19, r);
  if (r > edge) blend *= 1 - smoothstep(surf + 1.5, surf + 5.5, y);
  return lerp(y, poolY, blend);
}

/** 河流雕刻（河谷、河床、河岸） */
function carveRiver(x: number, z: number, y: number): number {
  const info = river.query(x, z);
  const edge = info.halfWidth * 1.05 + 0.06;
  const bankW = 13.5;
  if (info.dist > edge + bankW) return y;
  const surf = info.surfaceY;
  let ry: number;
  if (info.dist < edge) {
    const u = info.dist / edge;
    const bedNoise = (fbm(x * 0.36 + 1.3, z * 0.24 - 4.2, 2, 131) - 0.5) * 0.3;
    ry = surf - info.depth * (1 - u * u) + bedNoise * (1 - u * 0.65) + smoothstep(0.84, 1.0, u) * 0.07;
  } else {
    const e = info.dist - edge;
    const k = 1 - smoothstep(0, bankW, e);
    const riseNoise = 1 + (fbm(x * 0.03 + 3.3, z * 0.03 - 1.1, 2, 177) - 0.5) * 0.5;
    const bankRise = 4.4 * riseNoise;
    const bankY = surf + 0.12 + Math.pow(smoothstep(0, bankW, e), 0.78) * bankRise + e * 0.035;
    ry = lerp(y, bankY, k);
  }
  // 在水潭出口处与潭底平滑融合：从潭心向外很快过渡为完整河道（不保留封堵出口的潭缘土坎）
  const blendIn = smoothstep(0.0, 0.016, info.t);
  return lerp(y, ry, blendIn);
}

/** 高原溪流雕刻 */
function carvePlateauStream(x: number, z: number, y: number): number {
  if (z > -147.0 || z < -252) return y;
  const upMask = 1 - smoothstep(-238, -252, z);
  if (upMask <= 0) return y;
  const ds = Math.abs(x - streamCenterX(z));
  const halfW = 3.7 + 0.7 * Math.sin(z * 0.09 + 0.6);
  const reach = halfW + 8.5;
  if (ds > reach) return y;
  const sy = streamSurfaceY(z);
  const cz = cliffLineZ(x);
  if (ds < halfW) {
    // 水槽：沿中心线开槽，一直延伸到崖口溢流缺口（以崖口线为基准收束），槽外崖面保持原始岩体
    const maskZ = (1 - smoothstep(cz + 2.0, cz + 3.2, z)) * upMask;
    if (maskZ <= 0) return y;
    const u = ds / halfW;
    const target = sy - 1.25 + 1.25 * u * u + (fbm(x * 0.4, z * 0.3, 2, 151) - 0.5) * 0.25;
    return lerp(y, target, maskZ);
  }
  // 堤岸：台地顶面以内保持完整高度（不受溢流缺口影响，防止低洼一侧水面外溢），崖口外侧逐渐融入原岩
  const bankMask = (1 - smoothstep(cz + 1.2, cz + 2.8, z)) * upMask;
  if (bankMask <= 0) return y;
  const e = ds - halfW;
  const k = 1 - smoothstep(0, 8.5, e);
  const bankY = sy + 0.08 + Math.pow(smoothstep(0, 8.5, e), 0.8) * 2.6;
  // 最低堤岸高度：槽缘外侧 1.6m 内抬升到水面以上 ~1m，并向外逐渐融入原地形
  const levee = sy + 0.1 + 0.95 * smoothstep(0, 1.6, e) * (1 - smoothstep(4.5, 8.5, e));
  const target = Math.max(lerp(y, bankY, k), levee);
  return lerp(y, target, bankMask);
}

/** 世界地形高度（最终值） */
export function heightAt(x: number, z: number): number {
  const w = biomeWeights(x, z);
  let y = rawTerrainHeight(x, z, w);
  y = carvePlateauStream(x, z, y);
  y = carvePool(x, z, y);
  y = carveRiver(x, z, y);
  return y;
}

/** 无切割的基础高度采样（用于特殊装饰高度判断） */
export function rawHeightAt(x: number, z: number): number {
  return rawTerrainHeight(x, z);
}

/** 地形法线（有限差分） */
export function terrainNormal(x: number, z: number, out = { x: 0, y: 1, z: 0 }) {
  const e = 0.85;
  const hl = heightAt(x - e, z);
  const hr = heightAt(x + e, z);
  const hd = heightAt(x, z - e);
  const hu = heightAt(x, z + e);
  const nx = hl - hr;
  const nz = hd - hu;
  const ny = 2 * e;
  const l = Math.hypot(nx, ny, nz) || 1;
  out.x = nx / l;
  out.y = ny / l;
  out.z = nz / l;
  return out;
}

/** 地表材质权重（给地形着色器使用） */
export interface TerrainSurface {
  h: number;
  grass: number;
  dirt: number;
  rock: number;
  sand: number;
  wet: number;
  /** 顶点微调色（RGB 0.6~1.15） */
  tint: [number, number, number];
}

export function terrainSurfaceAt(x: number, z: number): TerrainSurface {
  const w = biomeWeights(x, z);
  const h = heightAt(x, z);
  const e = 1.1;
  const hx = (heightAt(x + e, z) - heightAt(x - e, z)) / (2 * e);
  const hz = (heightAt(x, z + e) - heightAt(x, z - e)) / (2 * e);
  const slope = Math.hypot(hx, hz);

  const info = river.query(x, z);
  const pm = poolMetric(x, z);
  const riverEdge = info.halfWidth * 1.05 + 0.06;
  const inRiver = info.dist < riverEdge;
  const riverShoreDist = Math.abs(info.dist - riverEdge);
  const poolEdge = pm.edge;
  const inPool = pm.r < poolEdge;
  const poolShoreDist = Math.abs(pm.r - poolEdge);

  // 高原溪流附近
  let streamEdgeDist = 99;
  if (z < -147 && z > -252) {
    const ds = Math.abs(x - streamCenterX(z));
    streamEdgeDist = Math.abs(ds - 4.0);
  }

  // 岩壁 / 坡度
  const cliffZone = cliffLineZ(x) + 1 < z && z < cliffLineZ(x) + 11;
  const cliffSlope = cliffZone ? 1 : 0;
  let rock = smoothstep(0.82, 1.75, slope) + cliffSlope * 0.85;
  rock = Math.max(rock, smoothstep(0.55, 0.95, w.valley) * smoothstep(0.62, 0.86, fbm(x * 0.06, z * 0.06, 3, 211)) * 0.85);
  // 瀑布周围的湿润岩石与崖底乱石
  const fallsRock = Math.exp(-(((x + 42) / 24) ** 2 + ((z + 139) / 17) ** 2));
  rock += fallsRock * 0.55;

  // 沙石河岸与河床
  const shoreNoise = fbm(x * 0.14, z * 0.14, 2, 223);
  let sand = 0;
  const riverBand = 1 - smoothstep(0.0, 2.3 + shoreNoise * 2.6, riverShoreDist);
  const poolBand = 1 - smoothstep(0.0, 2.8 + shoreNoise * 2.4, poolShoreDist);
  const streamBand = 1 - smoothstep(0.0, 2.6, streamEdgeDist);
  if (info.dist < riverEdge + 8.5) {
    sand += riverBand * 0.92 + (inRiver ? 0.75 : 0);
  }
  if (pm.r < poolEdge + 9.5) {
    sand += poolBand * 0.9 + (inPool ? 0.72 : 0);
  }
  if (streamEdgeDist < 8) {
    sand += streamBand * 0.85 + (streamEdgeDist < 0.4 ? 0.5 : 0);
  }
  // 沙洲噪声：草甸河湾偶有沙地
  sand += w.meadow * smoothstep(0.7, 0.85, shoreNoise) * (1 - smoothstep(3.5, 8.5, info.dist - riverEdge)) * 0.3;
  sand = clamp(sand, 0, 1);

  // 腐殖土 / 落叶层：森林与古树区
  let dirt = 0;
  const floorNoise = fbm(x * 0.045 + 9.1, z * 0.045 - 2.7, 3, 227);
  dirt += w.deep * 0.56 + w.ancient * 0.86 + w.jungle * 0.42 + w.valley * 0.3;
  dirt *= smoothstep(0.28, 0.72, floorNoise * 0.65 + 0.35 * (1 - w.meadow));
  dirt += w.ancient * Math.exp(-((x - ANCIENT_TREE_POS.x) ** 2 + (z - ANCIENT_TREE_POS.z) ** 2) / (31 * 31)) * 0.55;
  dirt += (1 - smoothstep(0.35, 0.62, floorNoise)) * 0.12 * (1 - w.meadow * 0.8);
  dirt = clamp(dirt, 0, 1);

  if (cliffZone) {
    // 崖面全部为湿裸岩
    rock = 1;
    sand = 0;
    dirt = 0;
  }
  // 岸边不可能是厚草皮
  const shoreCut = clamp(sand * 1.4 + rock, 0, 1);

  // 草与其他权重归一化
  let grass = clamp(1.0 - dirt - rock - sand, 0.02, 1);
  grass *= 1 - smoothstep(0.55, 0.95, shoreCut) * 0.65;
  grass = Math.max(grass, 0.02);

  const sum = grass + dirt + rock + sand || 1;
  grass /= sum;
  dirt /= sum;
  rock /= sum;
  sand /= sum;

  // 湿度：水下、水岸与瀑布水雾区
  let wet = 0;
  if (inRiver) wet = 1;
  else wet = (1 - smoothstep(0, 3.2, riverShoreDist)) * 0.85;
  if (inPool) wet = 1;
  else wet = Math.max(wet, (1 - smoothstep(0, 3.4, poolShoreDist)) * 0.9);
  wet = Math.max(wet, (1 - smoothstep(0, 3.0, streamEdgeDist)) * 0.85);
  wet = Math.max(wet, Math.exp(-(((x + 42) / 18) ** 2 + ((z + 132) / 14) ** 2)) * 0.65);
  const wNoise = fbm(x * 0.08, z * 0.08, 2, 229);
  wet = Math.max(wet, w.jungle * 0.28 * wNoise, w.deep * 0.14 * wNoise);
  if (cliffZone) wet = Math.max(wet, 0.55);

  // 顶点色微调
  const v1 = fbm(x * 0.035 + 3.7, z * 0.035 - 5.2, 3, 233);
  const v2 = fbm(x * 0.11, z * 0.11, 2, 239);
  const bright = 0.76 + v1 * 0.34 + (v2 - 0.5) * 0.12;
  let r = bright * (0.9 + w.meadow * 0.05 + (v2 - 0.5) * 0.15);
  let g = bright * (0.98 + w.jungle * 0.04 - w.valley * 0.07);
  let b = bright * (0.84 - w.valley * 0.04 + (v1 - 0.5) * 0.1);
  if (rock > 0.4) {
    const k = smoothstep(0.4, 0.95, rock) * 0.35;
    r *= 1 - 0.08 * k;
    g *= 1 - 0.06 * k;
    b *= 1 - 0.02 * k;
  }
  if (inRiver || inPool) {
    const dk = 0.72;
    r *= dk;
    g *= dk * 1.02;
    b *= dk * 1.05;
  }
  return { h, grass, dirt, rock, sand, wet, tint: [clamp(r, 0.5, 1.2), clamp(g, 0.5, 1.2), clamp(b, 0.5, 1.2)] };
}
