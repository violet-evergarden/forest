import * as THREE from 'three';
import { clamp, lerp } from '../core/noise';

export type RGB = [number, number, number];

/**
 * 通用网格累积器：将树干、枝条、叶卡等合并为单个 BufferGeometry，
 * 减少 draw call，并自动维护 position / normal / uv / color / aWind。
 */
export type Blade4 = [number, number, number, number];

export class GeoBuilder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  col: number[] = [];
  wind: number[] = [];
  /** 可选：每顶点草叶独立运动参数（仅在调用 enableBladeVars() 的几何体上生成） */
  gust: number[] | null = null;
  flex: number[] | null = null;
  private curBladeGust: Blade4 = [0, 0, 0, 0];
  private curBladeFlex: Blade4 = [0, 0, 0, 0];
  idx: number[] = [];

  get vertexCount(): number {
    return this.pos.length / 3;
  }

  /** 开启每顶点草叶独立参数（aGust / aFlex）输出；需在推入第一个顶点前调用 */
  enableBladeVars() {
    if (!this.gust) {
      const base = (this.pos.length / 3) * 4;
      this.gust = new Array(base).fill(0);
      this.flex = new Array(base).fill(0);
    }
  }

  /** 设置当前草叶 / 叶片 / 枝条的独立运动参数：
   *  gust = (相位 0..1, 频率倍率, 幅度倍率, 高度 m)；flex = (初始倾斜 0..1, 响应速度, 恢复速度, 宽度 m) */
  setBlade(g: Blade4, f: Blade4) {
    this.curBladeGust = g;
    this.curBladeFlex = f;
  }

  /** 为最近推入的顶点镜像写入当前草叶参数（供直接操作数组的 addTube 使用） */
  pushBladeVars() {
    if (this.gust && this.flex) {
      this.gust.push(this.curBladeGust[0], this.curBladeGust[1], this.curBladeGust[2], this.curBladeGust[3]);
      this.flex.push(this.curBladeFlex[0], this.curBladeFlex[1], this.curBladeFlex[2], this.curBladeFlex[3]);
    }
  }

  pushVertex(p: THREE.Vector3 | [number, number, number], n: THREE.Vector3, u: number, v: number, c: RGB, w: number): number {
    const id = this.pos.length / 3;
    if (p instanceof THREE.Vector3) this.pos.push(p.x, p.y, p.z);
    else this.pos.push(p[0], p[1], p[2]);
    this.nor.push(n.x, n.y, n.z);
    this.uv.push(u, v);
    this.col.push(c[0], c[1], c[2]);
    this.wind.push(w);
    this.pushBladeVars();
    return id;
  }

  /** 添加一个平面四边形（p0 左下 → p1 右下 → p2 右上 → p3 左上） */
  quad(
    p0: THREE.Vector3,
    p1: THREE.Vector3,
    p2: THREE.Vector3,
    p3: THREE.Vector3,
    color: RGB,
    winds: [number, number, number, number],
    uvRect: [number, number, number, number] = [0, 0, 1, 1],
    normals?: [THREE.Vector3, THREE.Vector3, THREE.Vector3, THREE.Vector3],
  ) {
    const e1 = new THREE.Vector3().subVectors(p1, p0);
    const e2 = new THREE.Vector3().subVectors(p3, p0);
    const fn = new THREE.Vector3().crossVectors(e1, e2).normalize();
    const ns = normals ?? [fn, fn, fn, fn];
    const [u0, v0, u1, v1] = uvRect;
    const base = this.vertexCount;
    this.pushVertex(p0, ns[0], u0, v0, color, winds[0]);
    this.pushVertex(p1, ns[1], u1, v0, color, winds[1]);
    this.pushVertex(p2, ns[2], u1, v1, color, winds[2]);
    this.pushVertex(p3, ns[3], u0, v1, color, winds[3]);
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  /**
   * 添加带弯曲的网格叶卡。
   * 局部坐标：中心 origin，横向 right（uv.u 方向），纵向 up（uv.v 方向），法线 = right × up。
   * @param normalDir 用于柔和光照的球面法线方向
   */
  gridCard(
    origin: THREE.Vector3,
    right: THREE.Vector3,
    up: THREE.Vector3,
    width: number,
    height: number,
    colorFn: (u: number, v: number) => RGB,
    windFn: (u: number, v: number) => number,
    opts: {
      bulge?: number;
      segU?: number;
      segV?: number;
      uvRect?: [number, number, number, number];
      normalDir?: THREE.Vector3;
      normalBlend?: number;
    } = {},
  ) {
    const segU = opts.segU ?? 2;
    const segV = opts.segV ?? 2;
    const bulge = opts.bulge ?? 0;
    const [u0, v0, u1, v1] = opts.uvRect ?? [0, 0, 1, 1];
    const normal = new THREE.Vector3().crossVectors(right, up).normalize();
    const blend = opts.normalBlend ?? 0.72;
    const radial = opts.normalDir ?? normal;
    const base = this.vertexCount;
    for (let j = 0; j <= segV; j++) {
      const tv = j / segV;
      for (let i = 0; i <= segU; i++) {
        const tu = i / segU;
        const b = Math.sin(Math.PI * tu) * Math.sin(Math.PI * tv) * bulge;
        const p = new THREE.Vector3()
          .copy(origin)
          .addScaledVector(right, (tu - 0.5) * width)
          .addScaledVector(up, (tv - 0.5) * height)
          .addScaledVector(normal, b);
        // 轻微卷曲，避免整张卡片完全平整
        const curl = (tu - 0.5) * (tu - 0.5) * width * 0.06;
        p.addScaledVector(normal, -curl);
        const n = new THREE.Vector3().copy(normal).lerp(radial, blend).normalize();
        this.pushVertex(p, n, lerp(u0, u1, tu), lerp(v0, v1, tv), colorFn(tu, tv), windFn(tu, tv));
      }
    }
    for (let j = 0; j < segV; j++) {
      for (let i = 0; i < segU; i++) {
        const a = base + j * (segU + 1) + i;
        const b = a + 1;
        const c = a + (segU + 1);
        const d = c + 1;
        this.idx.push(a, b, c, b, d, c);
      }
    }
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(this.wind, 1));
    if (this.gust && this.flex && this.gust.length > 0 && this.gust.length === this.wind.length * 4) {
      g.setAttribute('aGust', new THREE.Float32BufferAttribute(this.gust, 4));
      g.setAttribute('aFlex', new THREE.Float32BufferAttribute(this.flex, 4));
    }
    g.setIndex(this.idx);
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

export interface TubeOptions {
  radialSeg?: number;
  uRepeat?: number;
  vScale?: number;
  lump?: number;
  capStart?: boolean;
  capEnd?: boolean;
  color?: RGB;
  colorFn?: (t: number, angle: number, pos: THREE.Vector3) => RGB;
  wind?: number;
  windFn?: (t: number, pos: THREE.Vector3) => number;
  seed?: number;
}

/** 沿路径生成带厚度的树干 / 枝条 / 树根 */
export function addTube(b: GeoBuilder, points: THREE.Vector3[], radii: number[], opts: TubeOptions = {}) {
  const seg = opts.radialSeg ?? 8;
  const uRepeat = opts.uRepeat ?? 2;
  const vScale = opts.vScale ?? 2.4;
  const lump = opts.lump ?? 0.06;
  const seed = opts.seed ?? 1.37;
  const len = points.length;
  if (len < 2) return;

  const baseIndex = b.vertexCount;
  let totalLen = 0;
  const cum: number[] = [0];
  for (let i = 1; i < len; i++) {
    totalLen += points[i].distanceTo(points[i - 1]);
    cum.push(totalLen);
  }

  const tangent = new THREE.Vector3();
  const ref = new THREE.Vector3();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();
  const n = new THREE.Vector3();
  const p = new THREE.Vector3();

  for (let i = 0; i < len; i++) {
    const a = Math.max(i - 1, 0);
    const c = Math.min(i + 1, len - 1);
    tangent.subVectors(points[c], points[a]).normalize();
    if (Math.abs(tangent.y) > 0.92) ref.set(1, 0, 0);
    else ref.set(0, 1, 0);
    side.crossVectors(tangent, ref).normalize();
    up.crossVectors(side, tangent).normalize();
    const r = radii[Math.min(i, radii.length - 1)];
    const v = cum[i] / vScale;
    const t = i / (len - 1);
    for (let s = 0; s <= seg; s++) {
      const ang = (s / seg) * Math.PI * 2;
      const wob = 1 + lump * (Math.sin(ang * 3 + i * 1.31 + seed) * 0.65 + Math.sin(ang * 5 - i * 0.72 + seed * 2.0) * 0.35);
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);
      n.set(0, 0, 0).addScaledVector(side, ca).addScaledVector(up, sa).normalize();
      p.copy(points[i]).addScaledVector(side, ca * r * wob).addScaledVector(up, sa * r * wob);
      const color = opts.colorFn ? opts.colorFn(t, ang, p) : opts.color ?? [1, 1, 1];
      const w = opts.windFn ? opts.windFn(t, p) : opts.wind ?? 0;
      b.pos.push(p.x, p.y, p.z);
      b.nor.push(n.x, n.y, n.z);
      b.uv.push((s / seg) * uRepeat, v);
      b.col.push(color[0], color[1], color[2]);
      b.wind.push(w);
      b.pushBladeVars();
    }
  }
  const ring = seg + 1;
  for (let i = 0; i < len - 1; i++) {
    for (let s = 0; s < seg; s++) {
      const a = baseIndex + i * ring + s;
      const c = a + ring;
      const d = c + 1;
      const e = a + 1;
      // 逆时针环绕，保证正面朝外并与径向外法线一致
      b.idx.push(a, c, e, e, c, d);
    }
  }
  // 端盖
  if (opts.capStart || opts.capEnd) {
    const addCap = (ringIdx: number, flip: boolean) => {
      const center = points[ringIdx].clone();
      const tdir = new THREE.Vector3();
      if (flip) tdir.subVectors(points[Math.min(ringIdx + 1, len - 1)], points[Math.max(ringIdx - 1, 0)]).normalize();
      else tdir.subVectors(points[Math.max(ringIdx - 1, 0)], points[Math.min(ringIdx + 1, len - 1)]).normalize();
      const cid = b.vertexCount;
      const colr = opts.colorFn ? opts.colorFn(ringIdx / (len - 1), 0, center) : opts.color ?? [1, 1, 1];
      const w = opts.windFn ? opts.windFn(ringIdx / (len - 1), center) : opts.wind ?? 0;
      b.pos.push(center.x, center.y, center.z);
      b.nor.push(tdir.x, tdir.y, tdir.z);
      b.uv.push(0.5, 0.5);
      b.col.push(colr[0], colr[1], colr[2]);
      b.wind.push(w);
      b.pushBladeVars();
      for (let s = 0; s < seg; s++) {
        const a = baseIndex + ringIdx * ring + s;
        const e = a + 1;
        if (flip) b.idx.push(cid, a, e);
        else b.idx.push(cid, e, a);
      }
    };
    if (opts.capStart) addCap(0, true);
    if (opts.capEnd) addCap(len - 1, false);
  }
}

/** 用 Catmull-Rom 样条细分路径点与半径（用于弯曲的枝干和树根） */
export function smoothPath(points: THREE.Vector3[], radii: number[], steps = 6): { points: THREE.Vector3[]; radii: number[] } {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5);
  const outP: THREE.Vector3[] = [];
  const outR: number[] = [];
  const total = (points.length - 1) * steps;
  for (let i = 0; i <= total; i++) {
    const t = i / total;
    outP.push(curve.getPoint(t));
    const f = t * (radii.length - 1);
    const i0 = Math.min(Math.floor(f), radii.length - 2);
    const k = f - i0;
    outR.push(lerp(radii[i0], radii[i0 + 1], clamp(k, 0, 1)));
  }
  return { points: outP, radii: outR };
}

/** 随机单位向量（避免极点聚集） */
export function randomDir(rng: { float(a: number, b: number): number }): THREE.Vector3 {
  const z = rng.float(-1, 1);
  const a = rng.float(0, Math.PI * 2);
  const r = Math.sqrt(Math.max(0, 1 - z * z));
  return new THREE.Vector3(Math.cos(a) * r, z, Math.sin(a) * r);
}

/** 在 [1±vary] 范围内产生带色相偏移的白色亮度颜色（用于实例着色） */
export function varyColor(rng: { float(a: number, b: number): number }, base: RGB, vary = 0.12, hueVary = 0.04): RGB {
  const l = 1 + rng.float(-vary, vary);
  return [
    clamp(base[0] * l * (1 + rng.float(-hueVary, hueVary)), 0, 2),
    clamp(base[1] * l * (1 + rng.float(-hueVary * 0.5, hueVary * 0.5)), 0, 2),
    clamp(base[2] * l * (1 + rng.float(-hueVary, hueVary)), 0, 2),
  ];
}
