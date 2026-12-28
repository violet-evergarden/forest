import * as THREE from 'three';
import { clamp } from '../core/noise';
import { LOD_EXTRA_LAYER, StreamingSystem } from '../world/streaming';

export interface ChunkedBuildOptions {
  castShadow?: boolean;
  receiveShadow?: boolean;
  /** 旧版距离分区参数（流式系统使用统一 LOD 半径，保留字段以兼容调用） */
  maxDist?: number;
  layer?: number;
  renderOrder?: number;
  name?: string;
  /** LOD1 中景层可选的更轻量材质（例如远景低成本草毯风场） */
  farMaterial?: THREE.Material;
}

interface ChunkRecord {
  mesh: THREE.InstancedMesh;
  center: THREE.Vector3;
  maxDist: number;
}

let activeStreaming: StreamingSystem | null = null;

/** 由主程序在构建植被前注入统一流式加载系统 */
export function setStreamingSystem(sys: StreamingSystem | null) {
  activeStreaming = sys;
}

export function getStreamingSystem(): StreamingSystem | null {
  return activeStreaming;
}

/**
 * 植被散布收集器（兼容旧 API）。
 * 现在只累积紧凑的实例数据，build() 会把数据注册进统一的 StreamingSystem，
 * 由流式系统按 Chunk 懒加载、烘焙合并并管理 LOD，不再直接创建全局 InstancedMesh。
 */
export class ChunkInstancer {
  private xs: number[] = [];
  private zs: number[] = [];
  private mats: number[] = [];
  private cols: number[] = [];
  private name: string;
  count = 0;

  constructor(name: string, _size = 68) {
    this.name = name;
    void _size;
  }

  add(x: number, z: number, matrix: THREE.Matrix4, color: THREE.Color) {
    this.xs.push(x);
    this.zs.push(z);
    const e = matrix.elements;
    for (let i = 0; i < 16; i++) this.mats.push(e[i]);
    this.cols.push(color.r, color.g, color.b);
    this.count++;
  }

  build(_parent: THREE.Object3D, geometry: THREE.BufferGeometry, material: THREE.Material, opts: ChunkedBuildOptions = {}): ChunkRecord[] {
    void _parent;
    const sys = activeStreaming;
    if (!sys || this.count === 0) return [];
    const name = opts.name || this.name;
    const layer = opts.layer ?? LOD_EXTRA_LAYER;
    const baseOpts = { layer, castShadow: opts.castShadow ?? false, receiveShadow: opts.receiveShadow ?? true };
    sys.addCollectorBulk(0, name, geometry, material, baseOpts, this.xs, this.zs, this.mats, this.cols, 1, 0);

    // 中景 LOD1 简化植被：草丛稀疏采样，较大的灌木 / 芭蕉 / 竹子整体保留
    const isCarpet = name.includes('grass-carpet');
    const isBigPlant = name.startsWith('bush-') || name.startsWith('banana') || name.startsWith('bamboo');
    if (isCarpet) {
      sys.addCollectorBulk(1, `${name}-mid`, geometry, opts.farMaterial ?? material, { layer: LOD_EXTRA_LAYER, castShadow: false, receiveShadow: true }, this.xs, this.zs, this.mats, this.cols, 3, 1);
    } else if (isBigPlant) {
      sys.addCollectorBulk(1, `${name}-mid`, geometry, material, { layer: LOD_EXTRA_LAYER, castShadow: false, receiveShadow: true }, this.xs, this.zs, this.mats, this.cols, 1, 0);
    }
    return [];
  }
}

/** 兼容占位：可见性/加载统一交给 StreamingSystem.update */
export class ChunkLodManager {
  add(_records: ChunkRecord[]) {
    void _records;
  }
  update(_cameraPos: THREE.Vector3, _force = false) {
    void _cameraPos;
    void _force;
  }
}

export { clamp };
