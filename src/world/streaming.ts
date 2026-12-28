import * as THREE from 'three';
import { clamp } from '../core/noise';
import type { ImpostorAtlasHandle } from './impostor';
import { makeFadeVariant } from '../vegetation/materials';

export const CHUNK_SIZE = 64;
export const CHUNK_GRID = 8;
export const STREAM_WORLD_MIN = -256;
export const LOD_EXTRA_LAYER = 2;

const CHUNK_COUNT = CHUNK_GRID * CHUNK_GRID;

// LOD 距离（到 Chunk 包围盒的最近水平距离，单位：米）
export const LOD0_ENTER = 42;
export const LOD0_EXIT = 49;
export const LOD1_ENTER = 108;
export const LOD1_EXIT = 118;
export const LOD0_KEEP = 62;
export const LOD1_KEEP = 140;
export const LOD2_KEEP = 285;
export const LOD2_PRELOAD = 195;
/** LOD2 的构建上限略小于释放阈值，形成迟滞区间，避免在边界反复销毁 / 重建 */
export const LOD2_BUILD_MAX = 270;

export interface StreamMaterialOptions {
  layer?: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
}

export type VegKind = 'broad' | 'conifer';

interface Bucket {
  n: number;
  /** 每 19 个数字：16 个矩阵元素 + 3 个颜色分量 */
  data: number[];
}

interface Collector {
  name: string;
  lod: 0 | 1;
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  layer: number;
  castShadow: boolean;
  receiveShadow: boolean;
  buckets: (Bucket | null)[];
}

interface GeoCache {
  pos: Float32Array;
  nor: Float32Array;
  uv: Float32Array;
  col: Float32Array | null;
  wind: Float32Array | null;
  /** 每顶点草叶独立运动参数：aGust = (相位, 频率倍率, 幅度倍率, 高度) / aFlex = (初始倾斜, 响应速度, 恢复速度, 宽度) */
  gust: Float32Array | null;
  flex: Float32Array | null;
  index: Uint32Array;
  vcount: number;
  indexed: boolean;
  rawIndex: number[] | null;
}

export interface LodPayload {
  group: THREE.Group;
  meshes: THREE.Mesh[];
  vertexCount: number;
  buildMs: number;
}

interface Lod2Tree {
  kind: import('../vegetation/trees').TreeKind;
  variant: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  sx: number;
  sy: number;
  height: number;
  canopyRadius: number;
  trunkRadius: number;
  color: [number, number, number];
}

interface ChunkState {
  key: number;
  cx: number;
  cz: number;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  centerX: number;
  centerZ: number;
  sphere: THREE.Sphere;
  /** 三档 LOD 的 GPU 数据 */
  payload: [LodPayload | null, LodPayload | null, LodPayload | null];
  /** 当前规划的目标 LOD（-1 表示不需要显示） */
  targetLod: number;
  /** 上一帧实际主显示 LOD */
  shownLod: number;
  nearDist: number;
  inFrustum: boolean;
  viewDot: number;
  treeCount: number;
  lod2Trees: Lod2Tree[];
  /** LOD 平滑过渡状态 */
  transition: { from: number; to: number; t: number } | null;
  fadeMaterials: { mat: THREE.Material; base: number }[];
}

export interface StreamingStats {
  chunksVisible: number;
  chunksLoaded: number;
  chunksTotal: number;
  lod: { lod0: number; lod1: number; lod2: number };
  lodChunks: { lod0: number; lod1: number; lod2: number };
  pendingBuilds: number;
  buildsTotal: number;
  disposalsTotal: number;
  lastBuildMs: number;
  budgetMs: number;
  objectsLoaded: number;
  /** 当前已烘焙 Chunk 的顶点总数（用于内存估算） */
  verticesLoaded: number;
}

export interface StreamingFadeMaterial {
  material: THREE.Material;
  setFade: (v: number) => void;
}

export function chunkKeyAt(x: number, z: number): number {
  const cx = clamp(Math.floor((x - STREAM_WORLD_MIN) / CHUNK_SIZE), 0, CHUNK_GRID - 1);
  const cz = clamp(Math.floor((z - STREAM_WORLD_MIN) / CHUNK_SIZE), 0, CHUNK_GRID - 1);
  return cz * CHUNK_GRID + cx;
}

/** 植物 / 树木实例收集器：只存数据，不创建任何 GPU 资源 */
export class StreamCollectorHandle {
  count = 0;
  constructor(
    private sys: StreamingSystem,
    private col: Collector,
  ) {}

  add(x: number, z: number, matrix: THREE.Matrix4, color: THREE.Color | { r: number; g: number; b: number }) {
    const key = chunkKeyAt(x, z);
    let b = this.col.buckets[key];
    if (!b) {
      b = { n: 0, data: [] };
      this.col.buckets[key] = b;
    }
    const e = matrix.elements;
    const d = b.data;
    for (let i = 0; i < 16; i++) d.push(e[i]);
    d.push(color.r, color.g, color.b);
    b.n++;
    this.count++;
  }
}

export class StreamingSystem {
  readonly group: THREE.Group;
  readonly stats: StreamingStats = {
    chunksVisible: 0,
    chunksLoaded: 0,
    chunksTotal: CHUNK_COUNT,
    lod: { lod0: 0, lod1: 0, lod2: 0 },
    lodChunks: { lod0: 0, lod1: 0, lod2: 0 },
    pendingBuilds: 0,
    buildsTotal: 0,
    disposalsTotal: 0,
    lastBuildMs: 0,
    budgetMs: 2.4,
    objectsLoaded: 0,
    verticesLoaded: 0,
  };

  /** 每次构建 Chunk 自定义克隆材质（用于 LOD 淡入淡出）；由外部工厂提供 */
  fadeFactory: ((base: THREE.Material) => StreamingFadeMaterial | null) | null = (base) => {
    if (this.impostorAtlas && base === this.lod2Material) return this.impostorAtlas.makeFadeMaterial();
    return makeFadeVariant(base);
  };
  impostorAtlas: ImpostorAtlasHandle | null = null;
  /** 不参与淡入淡出的材质（例如贴图 alphaTest 植被可照样使用淡入淡出工厂） */
  fadeEnabled = true;
  buildBudgetMs = 2.4;
  chunkSize = CHUNK_SIZE;

  private chunks: ChunkState[] = [];
  private collectors: Record<0 | 1, Collector[]> = { 0: [], 1: [] };
  private collectorMap = new Map<string, Collector>();
  private geoCache = new WeakMap<THREE.BufferGeometry, GeoCache>();
  private scene: THREE.Scene;
  private frustum = new THREE.Frustum();
  private projScreen = new THREE.Matrix4();
  private tmpVec = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private tmpSphere = new THREE.Sphere();
  private camFwdX = 0;
  private camFwdZ = 0;
  private tasks: { rec: ChunkState; lod: number; score: number; kind: 'merge' | 'sil' }[] = [];
  private initialized = false;
  private matCacheKey = 0;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'forest-streaming';
    scene.add(this.group);
    for (let cz = 0; cz < CHUNK_GRID; cz++) {
      for (let cx = 0; cx < CHUNK_GRID; cx++) {
        const minX = STREAM_WORLD_MIN + cx * CHUNK_SIZE;
        const minZ = STREAM_WORLD_MIN + cz * CHUNK_SIZE;
        const centerX = minX + CHUNK_SIZE * 0.5;
        const centerZ = minZ + CHUNK_SIZE * 0.5;
        this.chunks.push({
          key: cz * CHUNK_GRID + cx,
          cx,
          cz,
          minX,
          maxX: minX + CHUNK_SIZE,
          minZ,
          maxZ: minZ + CHUNK_SIZE,
          centerX,
          centerZ,
          sphere: new THREE.Sphere(new THREE.Vector3(centerX, 16, centerZ), Math.SQRT2 * CHUNK_SIZE * 0.5 + 6),
          payload: [null, null, null],
          targetLod: 1,
          shownLod: 1,
          nearDist: 0,
          inFrustum: true,
          viewDot: 1,
          treeCount: 0,
          lod2Trees: [],
          transition: null,
          fadeMaterials: [],
        });
      }
    }
  }

  private getCollector(lod: 0 | 1, name: string, geometry: THREE.BufferGeometry, material: THREE.Material, opts: StreamMaterialOptions = {}): Collector {
    const mapKey = `${lod}|${name}|${material.uuid}|${opts.layer ?? (lod === 0 ? 0 : LOD_EXTRA_LAYER)}|${opts.castShadow ? 1 : 0}`;
    let col = this.collectorMap.get(mapKey);
    if (!col) {
      col = {
        name,
        lod,
        geometry,
        material,
        layer: opts.layer ?? (lod === 0 ? 0 : LOD_EXTRA_LAYER),
        castShadow: opts.castShadow ?? false,
        receiveShadow: opts.receiveShadow ?? true,
        buckets: new Array(CHUNK_COUNT).fill(null),
      };
      this.collectorMap.set(mapKey, col);
      this.collectors[lod].push(col);
    }
    return col;
  }

  /** 注册一个「几何体 + 材质」收集器，返回可添加实例的句柄 */
  registerCollector(lod: 0 | 1, name: string, geometry: THREE.BufferGeometry, material: THREE.Material, opts: StreamMaterialOptions = {}): StreamCollectorHandle {
    return new StreamCollectorHandle(this, this.getCollector(lod, name, geometry, material, opts));
  }

  /**
   * 批量写入收集器（平面数组：每实例 16 个矩阵元素 + 3 个颜色分量）。
   * @param stride 仅写入满足 i % stride === 0 的实例（用于生成 LOD1 稀疏草丛）
   */
  addCollectorBulk(
    lod: 0 | 1,
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    opts: StreamMaterialOptions,
    xs: number[],
    zs: number[],
    mats: number[],
    cols: number[],
    stride = 1,
    startOffset = 0,
  ): number {
    const col = this.getCollector(lod, name, geometry, material, opts);
    let added = 0;
    for (let r = startOffset; r < xs.length; r += stride) {
      const key = chunkKeyAt(xs[r], zs[r]);
      let b = col.buckets[key];
      if (!b) {
        b = { n: 0, data: [] };
        col.buckets[key] = b;
      }
      const d = b.data;
      const o = r * 16;
      const c = r * 3;
      for (let k = 0; k < 16; k++) d.push(mats[o + k]);
      d.push(cols[c], cols[c + 1], cols[c + 2]);
      b.n++;
      added++;
    }
    return added;
  }

  /** 便捷单次注册：直接添加一个实例（用于树木、岩石等） */
  addInstance(
    lod: 0 | 1,
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    opts: StreamMaterialOptions,
    x: number,
    z: number,
    matrix: THREE.Matrix4,
    color: THREE.Color,
  ) {
    this.registerCollector(lod, name, geometry, material, opts).add(x, z, matrix, color);
  }

  /** 注册一棵远景 LOD2 轮廓树（不立即生成几何体，按 Chunk 延迟烘焙） */
  addLod2Tree(
    kind: import('../vegetation/trees').TreeKind,
    variant: number,
    x: number,
    y: number,
    z: number,
    yaw: number,
    sx: number,
    sy: number,
    height: number,
    canopyRadius: number,
    trunkRadius: number,
    color: [number, number, number],
  ) {
    const key = chunkKeyAt(x, z);
    const rec = this.chunks[key];
    rec.lod2Trees.push({ kind, variant, x, y, z, yaw, sx, sy, height, canopyRadius, trunkRadius, color });
    rec.treeCount++;
  }

  setImpostorAtlas(atlas: ImpostorAtlasHandle) {
    this.impostorAtlas = atlas;
  }

  /** 非树木的大型对象计入 LOD 统计 */
  addTreeCount(x: number, z: number, n = 1) {
    this.chunks[chunkKeyAt(x, z)].treeCount += n;
  }

  finalize() {
    this.initialized = true;
    this.updateStats();
  }

  // -------------------------------------------------------------------------
  // 几何缓存
  // -------------------------------------------------------------------------
  private getGeoCache(geo: THREE.BufferGeometry): GeoCache {
    let c = this.geoCache.get(geo);
    if (c) return c;
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const nor = geo.getAttribute('normal') as THREE.BufferAttribute;
    const uvA = geo.getAttribute('uv') as THREE.BufferAttribute | undefined;
    const colA = geo.getAttribute('color') as THREE.BufferAttribute | undefined;
    const windA = geo.getAttribute('aWind') as THREE.BufferAttribute | undefined;
    const gustA = geo.getAttribute('aGust') as THREE.BufferAttribute | undefined;
    const flexA = geo.getAttribute('aFlex') as THREE.BufferAttribute | undefined;
    const vcount = pos.count;
    const indexA = geo.getIndex();
    const indexed = !!indexA;
    let index: Uint32Array;
    let rawIndex: number[] | null = null;
    if (indexA) {
      const src = indexA.array as ArrayLike<number>;
      index = new Uint32Array(indexA.count);
      for (let i = 0; i < indexA.count; i++) index[i] = src[i];
      rawIndex = Array.from(index as unknown as ArrayLike<number>);
    } else {
      index = new Uint32Array(vcount);
      for (let i = 0; i < vcount; i++) index[i] = i;
    }
    c = {
      pos: pos.array as Float32Array,
      nor: nor.array as Float32Array,
      uv: (uvA ? uvA.array : new Float32Array(vcount * 2)) as Float32Array,
      col: colA ? (colA.array as Float32Array) : null,
      wind: windA ? (windA.array as Float32Array) : null,
      gust: gustA ? (gustA.array as Float32Array) : null,
      flex: flexA ? (flexA.array as Float32Array) : null,
      index,
      vcount,
      indexed,
      rawIndex,
    };
    this.geoCache.set(geo, c);
    return c;
  }

  // -------------------------------------------------------------------------
  // Chunk LOD 烘焙
  // -------------------------------------------------------------------------
  private buildChunkPayload(rec: ChunkState, lod: number): LodPayload | null {
    const t0 = performance.now();
    const group = new THREE.Group();
    group.name = `chunk-${rec.cx}-${rec.cz}-lod${lod}`;
    const meshes: THREE.Mesh[] = [];
    let vertexCount = 0;

    if (lod === 2) {
      const geo = this.buildLod2Geometry(rec);
      if (geo) {
        const baseMat = (this.lod2Material ||= this.findLod2Material()!);
        let mat: THREE.Material = baseMat;
        if (this.fadeEnabled && this.fadeFactory) {
          const fade = this.fadeFactory(baseMat);
          if (fade) {
            mat = fade.material;
            (mat as unknown as { __setFade?: (v: number) => void }).__setFade = fade.setFade;
          }
        }
        const mesh = new THREE.Mesh(geo, mat);
        mesh.layers.set(LOD_EXTRA_LAYER);
        mesh.castShadow = false;
        mesh.receiveShadow = false;
        mesh.frustumCulled = true;
        mesh.matrixAutoUpdate = false;
        mesh.name = `lod2-${rec.cx}-${rec.cz}`;
        group.add(mesh);
        meshes.push(mesh);
        vertexCount = geo.getAttribute('position').count;
      }
      group.visible = false;
      this.group.add(group);
      return { group, meshes, vertexCount, buildMs: performance.now() - t0 };
    }

    // 汇总该 Chunk 在该 LOD 下所有 collector 的实例
    const byMat = new Map<THREE.Material, { cols: Collector[]; buckets: Bucket[]; layer: number; cast: boolean; receive: boolean }>();
    for (const col of this.collectors[lod as 0 | 1]) {
      const b = col.buckets[rec.key];
      if (!b || b.n === 0) continue;
      let g = byMat.get(col.material);
      if (!g) {
        g = { cols: [], buckets: [], layer: col.layer, cast: col.castShadow, receive: col.receiveShadow };
        byMat.set(col.material, g);
      }
      g.cols.push(col);
      g.buckets.push(b);
      if (col.castShadow) g.cast = true;
      if (col.receiveShadow) g.receive = true;
    }

    byMat.forEach((g, baseMat) => {
      const entries = g.cols.map((col, i) => ({ cache: this.getGeoCache(col.geometry), bucket: g.buckets[i] }));
      // 统计顶点与索引数量
      let totalV = 0;
      let totalI = 0;
      for (const e of entries) {
        totalV += e.cache.vcount * e.bucket.n;
        totalI += e.cache.index.length * e.bucket.n;
      }
      if (totalV === 0) return;
      const pos = new Float32Array(totalV * 3);
      const nor = new Float32Array(totalV * 3);
      const uv = new Float32Array(totalV * 2);
      const col = new Float32Array(totalV * 3);
      const wind = new Float32Array(totalV);
      let anyGust = false;
      let anyFlex = false;
      for (const e of entries) {
        if (e.cache.gust) anyGust = true;
        if (e.cache.flex) anyFlex = true;
      }
      const gustArr = anyGust ? new Float32Array(totalV * 4) : null;
      const flexArr = anyFlex ? new Float32Array(totalV * 4) : null;
      const idx = new Uint32Array(totalI);
      let vOff = 0;
      let iOff = 0;

      for (const { cache, bucket } of entries) {
        const d = bucket.data;
        const vc = cache.vcount;
        const stride = 19;
        for (let r = 0; r < bucket.n; r++) {
          const o = r * stride;
          const m0 = d[o], m1 = d[o + 1], m2 = d[o + 2];
          const m4 = d[o + 4], m5 = d[o + 5], m6 = d[o + 6];
          const m8 = d[o + 8], m9 = d[o + 9], m10 = d[o + 10];
          const m12 = d[o + 12], m13 = d[o + 13], m14 = d[o + 14];
          const cr = d[o + 16], cg = d[o + 17], cb = d[o + 18];
          // 旋转 + 非均匀缩放矩阵的近似法线变换
          const sx = Math.sqrt(m0 * m0 + m1 * m1 + m2 * m2) || 1;
          const sy = Math.sqrt(m4 * m4 + m5 * m5 + m6 * m6) || 1;
          const sz = Math.sqrt(m8 * m8 + m9 * m9 + m10 * m10) || 1;
          const u0x = m0 / sx, u0y = m1 / sx, u0z = m2 / sx;
          const u1x = m4 / sy, u1y = m5 / sy, u1z = m6 / sy;
          const u2x = m8 / sz, u2y = m9 / sz, u2z = m10 / sz;
          const srcPos = cache.pos;
          const srcNor = cache.nor;
          const srcUv = cache.uv;
          const srcCol = cache.col;
          const srcWind = cache.wind;
          const srcGust = cache.gust;
          const srcFlex = cache.flex;
          const pBase = vOff * 3;
          const uvBase = vOff * 2;
          const gBase = vOff * 4;
          for (let i = 0; i < vc; i++) {
            const j = i * 3;
            const x = srcPos[j], y = srcPos[j + 1], z = srcPos[j + 2];
            const k = pBase + j;
            pos[k] = m0 * x + m4 * y + m8 * z + m12;
            pos[k + 1] = m1 * x + m5 * y + m9 * z + m13;
            pos[k + 2] = m2 * x + m6 * y + m10 * z + m14;
            const nx = srcNor[j], ny = srcNor[j + 1], nz = srcNor[j + 2];
            const tx = (u0x * nx) / sx + (u1x * ny) / sy + (u2x * nz) / sz;
            const ty = (u0y * nx) / sx + (u1y * ny) / sy + (u2y * nz) / sz;
            const tz = (u0z * nx) / sx + (u1z * ny) / sy + (u2z * nz) / sz;
            const nl = 1 / (Math.sqrt(tx * tx + ty * ty + tz * tz) || 1);
            nor[k] = tx * nl;
            nor[k + 1] = ty * nl;
            nor[k + 2] = tz * nl;
            uv[uvBase + i * 2] = srcUv[i * 2];
            uv[uvBase + i * 2 + 1] = srcUv[i * 2 + 1];
            if (srcCol) {
              col[k] = srcCol[j] * cr;
              col[k + 1] = srcCol[j + 1] * cg;
              col[k + 2] = srcCol[j + 2] * cb;
            } else {
              col[k] = cr;
              col[k + 1] = cg;
              col[k + 2] = cb;
            }
            wind[vOff + i] = srcWind ? srcWind[i] : 0;
            if (gustArr) {
              const go = gBase + i * 4;
              if (srcGust) {
                gustArr[go] = srcGust[i * 4];
                gustArr[go + 1] = srcGust[i * 4 + 1];
                gustArr[go + 2] = srcGust[i * 4 + 2];
                gustArr[go + 3] = srcGust[i * 4 + 3];
              }
            }
            if (flexArr) {
              const fo = gBase + i * 4;
              if (srcFlex) {
                flexArr[fo] = srcFlex[i * 4];
                flexArr[fo + 1] = srcFlex[i * 4 + 1];
                flexArr[fo + 2] = srcFlex[i * 4 + 2];
                flexArr[fo + 3] = srcFlex[i * 4 + 3];
              }
            }
          }
          const srcIdx = cache.index;
          const iLen = srcIdx.length;
          for (let i = 0; i < iLen; i++) idx[iOff + i] = srcIdx[i] + vOff;
          vOff += vc;
          iOff += iLen;
        }
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.setAttribute('aWind', new THREE.BufferAttribute(wind, 1));
      if (gustArr) geo.setAttribute('aGust', new THREE.BufferAttribute(gustArr, 4));
      if (flexArr) geo.setAttribute('aFlex', new THREE.BufferAttribute(flexArr, 4));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      geo.computeBoundingSphere();
      geo.computeBoundingBox();

      let mat: THREE.Material = baseMat;
      let fade: StreamingFadeMaterial | null = null;
      if (this.fadeEnabled && this.fadeFactory) {
        fade = this.fadeFactory(baseMat);
        if (fade) {
          mat = fade.material;
          rec.fadeMaterials.push({ mat, base: 1 });
          // 用引用暂存 setFade 以便 update 时调用
          (mat as unknown as { __setFade?: (v: number) => void }).__setFade = fade.setFade;
        }
      }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = g.cast;
      mesh.receiveShadow = g.receive;
      mesh.layers.set(g.layer);
      mesh.matrixAutoUpdate = false;
      mesh.frustumCulled = true;
      mesh.name = `${rec.cx}-${rec.cz}-L${lod}-${(baseMat as THREE.Material & { name?: string }).name || ++this.matCacheKey}`;
      group.add(mesh);
      meshes.push(mesh);
      vertexCount += vOff;
    });

    group.visible = false;
    this.group.add(group);
    return { group, meshes, vertexCount, buildMs: performance.now() - t0 };
  }

  private lod2Material: THREE.Material | null = null;

  private findLod2Material(): THREE.Material | null {
    // lod2 材质由 main 通过 setLod2Material 注入；缺省回退到 MeshLambertMaterial
    return this.lod2Material || new THREE.MeshLambertMaterial({ vertexColors: true });
  }

  setLod2Material(m: THREE.Material) {
    this.lod2Material = m;
  }

  /** LOD2 远景：优先使用 Impostor 交叉卡片图集（贴近真实树形），否则回退到低模轮廓 */
  private buildLod2Geometry(rec: ChunkState): THREE.BufferGeometry | null {
    const trees = rec.lod2Trees;
    if (!trees.length) return null;
    const atlas = this.impostorAtlas;
    if (!atlas) return this.buildLod2SilhouetteGeometry(rec);
    const pos: number[] = [];
    const nor: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const wind: number[] = [];
    const idx: number[] = [];
    for (const t of trees) {
      const cell = atlas.cells[t.kind][t.variant];
      const h = t.height * t.sy * 1.13;
      const w = h * cell.aspect;
      for (let plane = 0; plane < 2; plane++) {
        const a = t.yaw + plane * (Math.PI / 2) + 0.35;
        const rx = Math.cos(a) * w * 0.5;
        const rz = Math.sin(a) * w * 0.5;
        const nx = -Math.sin(a) * 0.35;
        const nz = Math.cos(a) * 0.35;
        const nl = Math.hypot(nx, nz) || 1;
        const base = pos.length / 3;
        // 左下、右下、右上、左上
        pos.push(t.x - rx, t.y, t.z - rz, t.x + rx, t.y, t.z + rz, t.x + rx, t.y + h, t.z + rz, t.x - rx, t.y + h, t.z - rz);
        for (let k = 0; k < 4; k++) nor.push(nx / nl, 0.25, nz / nl);
        uv.push(cell.u0, cell.v0, cell.u1, cell.v0, cell.u1, cell.v1, cell.u0, cell.v1);
        for (let k = 0; k < 4; k++) col.push(t.color[0], t.color[1], t.color[2]);
        wind.push(0, 0, 0.55, 0.55);
        idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('aWind', new THREE.Float32BufferAttribute(wind, 1));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    return geo;
  }

  /** 为单个 Chunk 的远景树生成低模轮廓（无 Impostor 图集时的回退方案） */
  private buildLod2SilhouetteGeometry(rec: ChunkState): THREE.BufferGeometry | null {
    const trees = rec.lod2Trees;
    if (!trees.length) return null;
    const pos: number[] = [];
    const nor: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];

    const pushTri = (ax: number, ay: number, az: number, bx: number, by: number, bz: number, cx: number, cy: number, cz: number, r: number, g: number, b: number) => {
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      let nx = uy * vz - uz * vy;
      let ny = uz * vx - ux * vz;
      let nz = ux * vy - uy * vx;
      const l = Math.hypot(nx, ny, nz) || 1;
      nx /= l; ny /= l; nz /= l;
      const base = pos.length / 3;
      pos.push(ax, ay, az, bx, by, bz, cx, cy, cz);
      nor.push(nx, ny, nz, nx, ny, nz, nx, ny, nz);
      col.push(r, g, b, r, g, b, r, g, b);
      idx.push(base, base + 1, base + 2);
    };

    for (const t of trees) {
      const tKind: VegKind = t.kind === 'oak' || t.kind === 'maple' ? 'broad' : 'conifer';
      const cos = Math.cos(t.yaw), sin = Math.sin(t.yaw);
      const X = (lx: number, lz: number) => t.x + lx * cos + lz * sin;
      const Z = (lx: number, lz: number) => t.z - lx * sin + lz * cos;
      const H = t.height * t.sy;
      const [cr, cg, cb] = t.color;
      // 树干（四边形棱柱）
      const tr = Math.max(0.16, t.trunkRadius * t.sx * 0.7);
      const trunkTop = t.y + H * (tKind === 'conifer' ? 0.86 : 0.6);
      const trCol: [number, number, number] = [0.16, 0.11, 0.075];
      for (let s = 0; s < 4; s++) {
        const a0 = (s / 4) * Math.PI * 2 + 0.6;
        const a1 = ((s + 1) / 4) * Math.PI * 2 + 0.6;
        const x0 = Math.cos(a0) * tr, z0 = Math.sin(a0) * tr;
        const x1 = Math.cos(a1) * tr, z1 = Math.sin(a1) * tr;
        pushTri(X(x0, z0), t.y, Z(x0, z0), X(x1, z1), t.y, Z(x1, z1), X(x1, z1), trunkTop, Z(x1, z1), trCol[0], trCol[1], trCol[2]);
        pushTri(X(x0, z0), t.y, Z(x0, z0), X(x1, z1), trunkTop, Z(x1, z1), X(x0, z0), trunkTop, Z(x0, z0), trCol[0], trCol[1], trCol[2]);
      }
      if (tKind === 'broad') {
        // 阔叶树：三个低面数椭球体组成树冠
        const base: [number, number, number] = [cr * 0.34, cg * 0.47, cb * 0.2];
        const blobs: [number, number, number, number, number, number][] = [
          [0, 0.8, 0, 0.66, 0.3, 0.66],
          [0.34, 0.7, 0.16, 0.46, 0.22, 0.46],
          [-0.32, 0.73, -0.14, 0.44, 0.22, 0.44],
        ];
        for (const [ox, oy, oz, rx, ry, rz] of blobs) {
          const cxw = X(ox * t.canopyRadius * t.sx, oz * t.canopyRadius * t.sx);
          const czw = Z(ox * t.canopyRadius * t.sx, oz * t.canopyRadius * t.sx);
          const cyw = t.y + H * oy;
          const ax = rx * t.canopyRadius * t.sx;
          const ay = ry * H;
          const az = rz * t.canopyRadius * t.sx;
          // 八面体（8 个三角形）
          const px = [cxw + ax, cyw, czw], nx = [cxw - ax, cyw, czw];
          const py = [cxw, cyw + ay, czw], ny = [cxw, cyw - ay, czw];
          const pz = [cxw, cyw, czw + az], nz = [cxw, cyw, czw - az];
          const bright = 1.12, dark = 0.8;
          const quad = (a: number[], b: number[], c: number[], topMul: number) => {
            const rr = base[0] * (topMul > 1 ? bright : dark), gg = base[1] * (topMul > 1 ? bright : dark), bb = base[2] * (topMul > 1 ? bright : dark);
            pushTri(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], rr, gg, bb);
          };
          quad(px, py, pz, 1.12); quad(pz, py, nx, 1.12); quad(nx, py, nz, 1.12); quad(nz, py, px, 1.12);
          quad(pz, ny, px, 0.8); quad(nx, ny, pz, 0.8); quad(nz, ny, nx, 0.8); quad(px, ny, nz, 0.8);
        }
      } else {
        // 针叶树：三层六棱锥 + 树梢
        const base: [number, number, number] = [cr * 0.25, cg * 0.42, cb * 0.24];
        const layers: [number, number, number, number][] = [
          [0.28, 0.42, 1.0, 0.78],
          [0.48, 0.36, 0.74, 0.92],
          [0.67, 0.3, 0.47, 1.08],
          [0.82, 0.19, 0.25, 1.2],
        ];
        for (const [y0, hh, rr, br] of layers) {
          const yb = t.y + H * y0;
          const yt = t.y + H * (y0 + hh);
          const rad = rr * t.canopyRadius * t.sx;
          const sides = 6;
          for (let s = 0; s < sides; s++) {
            const a0 = (s / sides) * Math.PI * 2 + 0.3;
            const a1 = ((s + 1) / sides) * Math.PI * 2 + 0.3;
            const x0 = X(Math.cos(a0) * rad, Math.sin(a0) * rad), z0 = Z(Math.cos(a0) * rad, Math.sin(a0) * rad);
            const x1 = X(Math.cos(a1) * rad, Math.sin(a1) * rad), z1 = Z(Math.cos(a1) * rad, Math.sin(a1) * rad);
            pushTri(x0, yb, z0, x1, yb, z1, X(0, 0), yt, Z(0, 0), base[0] * br * 0.95, base[1] * br * 0.95, base[2] * br * 0.95);
          }
        }
      }
    }
    if (!pos.length) return null;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    return geo;
  }

  private ensurePayload(rec: ChunkState, lod: number): LodPayload | null {
    if (rec.payload[lod]) return rec.payload[lod];
    const p = this.buildChunkPayload(rec, lod);
    rec.payload[lod] = p;
    if (p) this.stats.buildsTotal++;
    return p;
  }

  private disposePayload(rec: ChunkState, lod: number) {
    const p = rec.payload[lod];
    if (!p) return;
    for (const m of p.meshes) {
      this.group.remove(m);
      // 材质若是 Chunk 级克隆（淡入淡出用），一并释放
      const anyM = m.material as THREE.Material & { userData?: { chunkClone?: boolean } };
      if (anyM.userData && anyM.userData.chunkClone) anyM.dispose();
      m.geometry.dispose();
    }
    this.group.remove(p.group);
    rec.payload[lod] = null;
    rec.fadeMaterials = rec.fadeMaterials.filter((fm) => p.meshes.some((m) => m.material === fm.mat) === false);
    this.stats.disposalsTotal++;
    if (rec.transition && (rec.transition.from === lod || rec.transition.to === lod)) rec.transition = null;
  }

  /** 同步预热出生点附近区块（在加载阶段调用，避免进入森林后出现空区块） */
  warmupSync(camera: THREE.PerspectiveCamera) {
    if (!this.initialized) this.initialized = true;
    camera.updateMatrixWorld();
    this.camFwdX = -camera.matrixWorld.elements[8];
    this.camFwdZ = -camera.matrixWorld.elements[10];
    const fl = Math.hypot(this.camFwdX, this.camFwdZ) || 1;
    this.camFwdX /= fl;
    this.camFwdZ /= fl;
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
    const camX = camera.position.x;
    const camZ = camera.position.z;
    for (const rec of this.chunks) {
      this.computeChunkView(rec, camX, camZ);
      const d = rec.nearDist;
      let target: number;
      if (d <= LOD0_ENTER) target = 0;
      else if (d <= LOD1_ENTER) target = 1;
      else if (d <= LOD2_KEEP && (rec.inFrustum || (rec.viewDot > 0.15 && d <= LOD2_PRELOAD))) target = 2;
      else target = -1;
      rec.targetLod = target;
      if (target === 0) {
        this.ensurePayload(rec, 1);
        this.ensurePayload(rec, 0);
      } else if (target === 1) {
        this.ensurePayload(rec, 1);
      } else if (target === 2) {
        this.ensurePayload(rec, 2);
      }
    }
    // 应用初始可见性（dt=0，不启动过渡）
    for (const rec of this.chunks) {
      const want = this.chooseShown(rec, rec.targetLod);
      rec.shownLod = want;
    }
    this.updateVisibilityOnly(camX, camZ, 0);
    this.updateStats();
  }

  private computeChunkView(rec: ChunkState, camX: number, camZ: number) {
    const dx = rec.minX > camX ? rec.minX - camX : camX > rec.maxX ? camX - rec.maxX : 0;
    const dz = rec.minZ > camZ ? rec.minZ - camZ : camZ > rec.maxZ ? camZ - rec.maxZ : 0;
    rec.nearDist = Math.hypot(dx, dz);
    const px = clamp(camX, rec.minX, rec.maxX);
    const pz = clamp(camZ, rec.minZ, rec.maxZ);
    let vx = px - camX;
    let vz = pz - camZ;
    const vl = Math.hypot(vx, vz);
    if (vl < 0.5) {
      rec.viewDot = 1;
    } else {
      vx /= vl;
      vz /= vl;
      rec.viewDot = vx * this.camFwdX + vz * this.camFwdZ;
    }
    rec.inFrustum = this.frustum.intersectsSphere(rec.sphere);
  }

  /** 每帧调用：规划 + 在时间预算内烘焙需要的 Chunk LOD */
  update(camera: THREE.PerspectiveCamera, dt: number) {
    if (!this.initialized) return;
    camera.updateMatrixWorld();
    this.camFwdX = -camera.matrixWorld.elements[8];
    this.camFwdZ = -camera.matrixWorld.elements[10];
    const fl = Math.hypot(this.camFwdX, this.camFwdZ) || 1;
    this.camFwdX /= fl;
    this.camFwdZ /= fl;
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen);
    const camX = camera.position.x;
    const camZ = camera.position.z;

    // 1. 规划阶段：仅遍历 64 个 Chunk 的元数据（不遍历任何植被对象）
    const tasks = this.tasks;
    tasks.length = 0;
    for (const rec of this.chunks) {
      this.computeChunkView(rec, camX, camZ);
      const d = rec.nearDist;
      const prev = rec.targetLod;
      let target: number;
      if (d <= (prev === 0 ? LOD0_EXIT : LOD0_ENTER)) target = 0;
      else if (d <= (prev === 1 ? LOD1_EXIT : LOD1_ENTER)) target = 1;
      else target = 2;
      const preloadView = rec.viewDot > 0.15 && d <= LOD2_PRELOAD;
      // 超出 LOD2_KEEP 的区块无论是否在视锥内都不再需要远景 LOD（避免越界后反复销毁 / 重建）
      const wantLod2 = d <= LOD2_KEEP && (rec.inFrustum || preloadView);
      if (target === 2 && !wantLod2) target = -1;
      rec.targetLod = target;

      // 释放远离的高成本 Chunk 资源
      if (rec.payload[0] && d > LOD0_KEEP) this.disposePayload(rec, 0);
      if (rec.payload[1] && d > LOD1_KEEP) this.disposePayload(rec, 1);
      if (rec.payload[2] && (d > LOD2_KEEP || (!wantLod2 && d > 140))) this.disposePayload(rec, 2);

      // 需要预加载 / 构建的 LOD（前方与视野内优先）
      const frontBonus = rec.inFrustum ? -22 : rec.viewDot > 0.3 ? -12 : 0;
      const wantLod0 = target === 0 || (d <= LOD0_ENTER + 8 && rec.viewDot > -0.15);
      const wantLod1 = (target >= 0 && target <= 1) || d <= LOD1_ENTER + 8;
      if (wantLod1 && !rec.payload[1]) {
        tasks.push({ rec, lod: 1, score: d + 18 + frontBonus, kind: 'merge' });
      }
      if (wantLod0 && !rec.payload[0]) {
        tasks.push({ rec, lod: 0, score: d + 0 + frontBonus, kind: 'merge' });
      }
      if (wantLod2 && d <= LOD2_BUILD_MAX && !rec.payload[2]) {
        tasks.push({ rec, lod: 2, score: d + 55 + frontBonus, kind: 'sil' });
      }
    }

    // 2. 构建阶段：按优先级在时间预算内处理任务，不阻塞主渲染线程
    tasks.sort((a, b) => a.score - b.score);
    this.stats.budgetMs = this.buildBudgetMs;
    const t0 = performance.now();
    // 上一帧有较重的烘焙任务时，本帧只处理一个任务，避免连续掉帧
    const maxTasks = this.stats.lastBuildMs > 6 ? 1 : 3;
    let built = 0;
    for (let i = 0; i < tasks.length; i++) {
      if (built >= maxTasks) break;
      if (built > 0 && performance.now() - t0 >= this.buildBudgetMs) break;
      const task = tasks[i];
      const before = performance.now();
      this.ensurePayload(task.rec, task.lod);
      this.stats.lastBuildMs = performance.now() - before;
      built++;
    }
    this.stats.pendingBuilds = Math.max(0, tasks.length - built);

    // 3. 更新 LOD 可见性 / 过渡
    this.updateVisibilityOnly(camX, camZ, dt);
    this.updateStats();
  }

  private chooseShown(rec: ChunkState, target: number): number {
    if (target === -1) return -1;
    if (target === 0) {
      if (rec.payload[0]) return 0;
      if (rec.payload[1]) return 1;
      if (rec.payload[2]) return 2;
      return -1;
    }
    if (target === 1) {
      if (rec.payload[1]) return 1;
      if (rec.payload[2]) return 2;
      if (rec.payload[0]) return 0;
      return -1;
    }
    if (rec.payload[2]) return 2;
    if (rec.payload[1]) return 1;
    return -1;
  }

  private setPayloadFade(rec: ChunkState, lod: number, fade: number) {
    const p = rec.payload[lod];
    if (!p) return;
    for (const m of p.meshes) {
      const fn = (m.material as unknown as { __setFade?: (v: number) => void }).__setFade;
      if (fn) fn(fade);
    }
  }

  private updateVisibilityOnly(_camX: number, _camZ: number, dt = 0) {
    for (const rec of this.chunks) {
      const target = rec.targetLod;
      const want = this.chooseShown(rec, target);
      // 处理正在进行的淡入淡出
      if (rec.transition) {
        const tr = rec.transition;
        tr.t = Math.min(1, tr.t + dt / 0.32);
        const fromP = rec.payload[tr.from];
        const toP = rec.payload[tr.to];
        if (!fromP || !toP) {
          // 某端已释放：直接结束过渡
          this.setPayloadFade(rec, tr.from, 1);
          if (toP) this.setPayloadFade(rec, tr.to, 1);
          rec.transition = null;
        } else {
          const k = tr.t * tr.t * (3 - 2 * tr.t);
          this.setPayloadFade(rec, tr.to, k);
          this.setPayloadFade(rec, tr.from, 1 - k);
          if (tr.t >= 1) {
            this.setPayloadFade(rec, tr.from, 1);
            this.setPayloadFade(rec, tr.to, 1);
            rec.transition = null;
            rec.shownLod = tr.to;
          }
        }
      }
      if (rec.shownLod !== want) {
        // 开启新的 LOD 淡入淡出（仅当两端 payload 都支持淡入淡出时）
        const oldP = rec.shownLod >= 0 ? rec.payload[rec.shownLod] : null;
        const newP = want >= 0 ? rec.payload[want] : null;
        const canFade =
          this.fadeEnabled &&
          oldP &&
          newP &&
          oldP.meshes.every((m) => !!(m.material as unknown as { __setFade?: unknown }).__setFade) &&
          newP.meshes.every((m) => !!(m.material as unknown as { __setFade?: unknown }).__setFade) &&
          Math.abs(rec.shownLod - want) >= 1 &&
          rec.shownLod >= 0 &&
          want >= 0;
        if (canFade) {
          // 先恢复旧过渡可能残留的淡入淡出值
          for (let l = 0; l < 3; l++) this.setPayloadFade(rec, l, 1);
          rec.transition = { from: rec.shownLod, to: want, t: 0 };
          this.setPayloadFade(rec, want, 0);
        } else {
          // 立即切换
          if (oldP) {
            for (const m of oldP.meshes) if ((m.material as unknown as { __setFade?: unknown }).__setFade) this.setPayloadFade(rec, rec.shownLod, 1);
          }
          rec.transition = null;
        }
        rec.shownLod = want;
      }

      // 设置可见性：过渡期间同时显示 from 与 to；否则只显示 shownLod
      const showFrom = rec.transition ? rec.transition.from : -1;
      const showTo = rec.transition ? rec.transition.to : want;
      for (let lod = 0; lod < 3; lod++) {
        const p = rec.payload[lod];
        if (!p) continue;
        const visible = lod === showFrom || lod === showTo;
        p.group.visible = visible;
        // 额外剔除：Chunk 级视锥判断（渲染器也会按 Mesh 包围球测试，这里省去 draw 提交）
      }
    }
  }

  private updateStats() {
    let loaded = 0;
    let visible = 0;
    let lod0 = 0, lod1 = 0, lod2 = 0;
    let c0 = 0, c1 = 0, c2 = 0;
    let objects = 0;
    let verts = 0;
    for (const rec of this.chunks) {
      const any = rec.payload[0] || rec.payload[1] || rec.payload[2];
      if (any) loaded++;
      const s = rec.shownLod;
      let active = s;
      if (rec.transition) active = rec.transition.to;
      if (active >= 0) visible++;
      if (active === 0) { lod0 += rec.treeCount; c0++; }
      else if (active === 1) { lod1 += rec.treeCount; c1++; }
      else if (active === 2) { lod2 += rec.treeCount; c2++; }
      if (rec.payload[0]) { objects += rec.payload[0].meshes.length; verts += rec.payload[0].vertexCount; }
      if (rec.payload[1]) { objects += rec.payload[1].meshes.length; verts += rec.payload[1].vertexCount; }
      if (rec.payload[2]) { objects += rec.payload[2].meshes.length; verts += rec.payload[2].vertexCount; }
    }
    const st = this.stats;
    st.chunksLoaded = loaded;
    st.chunksVisible = visible;
    st.lod.lod0 = lod0;
    st.lod.lod1 = lod1;
    st.lod.lod2 = lod2;
    st.lodChunks.lod0 = c0;
    st.lodChunks.lod1 = c1;
    st.lodChunks.lod2 = c2;
    st.objectsLoaded = objects;
    st.verticesLoaded = verts;
  }
}
