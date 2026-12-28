import * as THREE from 'three';
import { POOL, cliffLineZ, poolRadiusAt } from './config';
import { heightAt } from './heightfield';

/**
 * Water Boundary System（统一水体边界系统）
 *
 * 所有水体（水潭 / 河流 / 高原溪流）共享同一套「地形-水面」边界规则：
 *   1. 水陆分界线 = 地形高度与水面高度的交线，由 heightAt() 直接求得，而不是人工固定宽度；
 *   2. 水体网格外缘精确落在交线上，并以「下折裙边（tuck）」沉入地形 5~7cm，
 *      由深度测试自然形成水陆交界，既不会悬浮也不会盖住岸边；
 *   3. 水潭边界以极角查找表描述（POOL_RIM），河流出口处由河道切穿潭缘土坎，
 *      以极角范围的「出口」扇区与河道网格互补拼接（河道着色器据此裁掉水潭内部片元）；
 *   4. 提供审计接口（audit）在启动时自动检测：水面高于地形、岸边裙边悬空、
 *      瀑布水帘嵌入岩壁、落点越出水潭等穿模情况。
 */

export const POOL_RIM_SEG = 128;

export interface ShoreSpan {
  /** 中心线负侧（-n 方向）水边线距离（正数） */
  neg: number;
  /** 中心线正侧（+n 方向）水边线距离（正数） */
  pos: number;
  valid: boolean;
}

/**
 * 沿横截面从中心向两侧扫描地形，找到地形与水面相交的位置。
 * 返回值是两侧水边线到中心的距离；若中心点不在水面之下则该截面无水。
 */
export function findShoreSpan(
  cx: number,
  cz: number,
  nx: number,
  nz: number,
  surfY: number,
  maxSide: number,
  step = 0.12,
  cliffClip = false,
): ShoreSpan {
  const span: ShoreSpan = { neg: 0, pos: 0, valid: false };
  // 崖口溢流缺口之外（已越过崖口线）的截面不生成水面
  if (cliffClip && cz > cliffLineZ(cx) + 0.35) return span;
  const centerH = heightAt(cx, cz);
  if (centerH >= surfY - 0.015) return span;
  const n = Math.ceil(maxSide / step);
  let lastPos = -1;
  let lastNeg = -1;
  for (let i = 0; i <= n; i++) {
    const d = i * step;
    const px = cx + nx * d;
    const pz = cz + nz * d;
    if (cliffClip && pz > cliffLineZ(px) + 0.35) {
      // 越过崖口溢流缺口：水面不能越过岩壁出口悬在崖面上
    } else if (heightAt(px, pz) < surfY - 0.004) lastPos = i;
    const qx = cx - nx * d;
    const qz = cz - nz * d;
    if (cliffClip && qz > cliffLineZ(qx) + 0.35) {
      // 同上（负侧）
    } else if (heightAt(qx, qz) < surfY - 0.004) lastNeg = i;
  }
  const posCross = lastPos < 0 ? 0.02 : Math.min(maxSide, lastPos * step + step);
  const negCross = lastNeg < 0 ? 0.02 : Math.min(maxSide, lastNeg * step + step);
  span.pos = posCross;
  span.neg = negCross;
  span.valid = posCross + negCross > 0.12;
  return span;
}

// ---------------------------------------------------------------------------
// 水潭边界查找表
// ---------------------------------------------------------------------------

let rimTable: Float32Array | null = null;
let rimMouth: Uint8Array | null = null;
let rimTex: THREE.DataTexture | null = null;

function buildPoolRim(): Float32Array {
  if (rimTable) return rimTable;
  const seg = POOL_RIM_SEG;
  const rim = new Float32Array(seg);
  const mouth = new Uint8Array(seg);
  const surf = POOL.waterY;
  const step = 0.08;
  for (let i = 0; i < seg; i++) {
    const a = -Math.PI + (i / seg) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const edge = poolRadiusAt(a);
    const start = edge * 0.86;
    const limit = edge + 5.6;
    let lastBelow = -1;
    for (let r = start; r <= limit; r += step) {
      const h = heightAt(POOL.x + ca * r, POOL.z + sa * r);
      if (h < surf - 0.002) lastBelow = r;
    }
    let rr: number;
    if (lastBelow < 0) {
      // 整条射线都在水面之上（理论上不会出现）
      rr = edge;
    } else {
      rr = Math.min(limit, lastBelow + step);
      // 超过常规潭缘土坎范围仍在水下 => 河道出口切穿了土坎
      if (rr - edge > 4.2) {
        mouth[i] = 1;
        rr = edge + 1.9;
      }
    }
    rim[i] = rr;
  }
  // 口部与相邻常规潭缘之间做一次轻度平滑，避免网格出现台阶
  for (let pass = 0; pass < 2; pass++) {
    const copy = rim.slice();
    for (let i = 0; i < seg; i++) {
      if (mouth[i]) {
        const prev = rim[(i - 1 + seg) % seg];
        const next = rim[(i + 1) % seg];
        const minN = Math.min(prev, next);
        const cur = copy[i];
        if (cur < minN - 0.01) rim[i] = cur * 0.7 + minN * 0.3;
      }
    }
  }
  rimTable = rim;
  rimMouth = mouth;
  return rim;
}

/** 极角（弧度，任意范围）处水潭水边线半径 */
export function poolRimRadiusAt(angle: number): number {
  const rim = rimTable ?? buildPoolRim();
  const seg = POOL_RIM_SEG;
  const f = ((angle + Math.PI) / (Math.PI * 2)) * seg;
  const i0 = Math.floor(f);
  const t = f - i0;
  const a = rim[((i0 % seg) + seg) % seg];
  const b = rim[(((i0 + 1) % seg) + seg) % seg];
  return a + (b - a) * t;
}

/** 该角度是否位于河流出口（被河道切穿的潭缘）扇区 */
export function isPoolMouthAngle(angle: number): boolean {
  if (!rimMouth) buildPoolRim();
  const seg = POOL_RIM_SEG;
  const f = ((angle + Math.PI) / (Math.PI * 2)) * seg;
  const i = ((Math.round(f) % seg) + seg) % seg;
  return rimMouth![i] === 1;
}

/** 某点是否位于水潭水面范围（含出口封口半径）内 */
export function isInsidePoolWater(x: number, z: number, inset = 0): boolean {
  const dx = x - POOL.x;
  const dz = z - POOL.z;
  const r = Math.hypot(dx, dz);
  return r < poolRimRadiusAt(Math.atan2(dz, dx)) - inset;
}

/**
 * 水潭边界 1D 浮点纹理（129 × 1，首尾重复以便线性插值环绕），
 * 供河道着色器裁掉落在水潭范围内的片元（渲染与几何互补衔接）。
 */
export function getPoolRimTexture(): THREE.DataTexture {
  if (rimTex) return rimTex;
  const rim = rimTable ?? buildPoolRim();
  const seg = POOL_RIM_SEG;
  const data = new Float32Array(seg + 1);
  for (let i = 0; i < seg; i++) data[i] = rim[i];
  data[seg] = rim[0];
  const tex = new THREE.DataTexture(data, seg + 1, 1, THREE.RedFormat, THREE.FloatType);
  tex.name = 'pool-rim-table';
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  rimTex = tex;
  return tex;
}

// ---------------------------------------------------------------------------
// 审计工具
// ---------------------------------------------------------------------------

export interface WaterAuditIssue {
  kind: 'water-over-land' | 'edge-floating' | 'edge-buried' | 'sheet-in-rock' | 'fall-outside-pool';
  body: string;
  count: number;
  worst: number;
  sample: [number, number, number];
}

export interface WaterBoundaryAudit {
  bodies: Record<string, { vertices: number; triangles: number; boundaryVerts: number }>;
  issues: WaterAuditIssue[];
  totalIssues: number;
  ok: boolean;
}

/** 审计一个水体网格：顶点是否越界压到陆地 / 边界裙边是否悬空或埋得过深 */
export function auditWaterMesh(
  name: string,
  geo: THREE.BufferGeometry,
  issues: WaterAuditIssue[],
  bodies: WaterBoundaryAudit['bodies'],
  opts: { clipPool?: boolean; poolMouth?: boolean } = {},
): void {
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const shore = geo.getAttribute('aShore') as THREE.BufferAttribute | undefined;
  const idx = geo.getIndex();
  const tri = idx ? idx.count / 3 : pos.count / 3;
  let boundary = 0;
  let overCount = 0;
  let overWorst = 0;
  let overSample: [number, number, number] = [0, 0, 0];
  let floatCount = 0;
  let floatWorst = 0;
  let floatSample: [number, number, number] = [0, 0, 0];
  let buriedCount = 0;
  let buriedWorst = 0;
  let buriedSample: [number, number, number] = [0, 0, 0];
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const s = shore ? shore.getX(i) : 0.5;
    // 河道网格在水潭范围内的部分由着色器裁掉（由水潭网格负责），不参与审计
    if (opts.clipPool) {
      const dx = x - POOL.x;
      const dz = z - POOL.z;
      if (Math.hypot(dx, dz) < poolRimRadiusAt(Math.atan2(dz, dx)) - 0.05) continue;
    }
    const h = heightAt(x, z);
    if (s < 0.06) {
      // 边界裙边：应恰好沉入地形 5~7cm（地形不低于裙边，且不高于裙边 0.7m 以上）
      boundary++;
      const cover = h - y;
      // 水潭出口扇区：潭缘被河道切穿，池面边界由河道网格在其下方续接，允许该处裙边跨在河道上空
      const mouthEdge = opts.poolMouth && isPoolMouthAngle(Math.atan2(z - POOL.z, x - POOL.x));
      if (cover < -0.06 && !mouthEdge) {
        floatCount++;
        const d = -cover;
        if (d > floatWorst) {
          floatWorst = d;
          floatSample = [x, y, z];
        }
      } else if (cover > 0.85) {
        buriedCount++;
        const d = cover;
        if (d > buriedWorst) {
          buriedWorst = d;
          buriedSample = [x, y, z];
        }
      }
    } else if (s > 0.3) {
      // 水面内部顶点：地形不应高于水面太多（否则水覆盖了陆地）
      const pen = h - y;
      if (pen > 0.12) {
        overCount++;
        if (pen > overWorst) {
          overWorst = pen;
          overSample = [x, y, z];
        }
      }
    }
  }
  bodies[name] = { vertices: pos.count, triangles: tri, boundaryVerts: boundary };
  if (overCount > 0) issues.push({ kind: 'water-over-land', body: name, count: overCount, worst: +overWorst.toFixed(3), sample: overSample });
  if (floatCount > 0) issues.push({ kind: 'edge-floating', body: name, count: floatCount, worst: +floatWorst.toFixed(3), sample: floatSample });
  if (buriedCount > 0) issues.push({ kind: 'edge-buried', body: name, count: buriedCount, worst: +buriedWorst.toFixed(3), sample: buriedSample });
}
