import * as THREE from 'three';
import { RNG, clamp, fbm, lerp, smoothstep } from '../core/noise';
import type { ColliderGrid } from '../player/colliders';
import type { TextureSet } from '../vegetation/textures';
import {
  ANCIENT_TREE_POS,
  POOL,
  WATERFALL,
  WORLD,
  biomeWeights,
  cliffLineZ,
  poolMetric,
  river,
} from './config';
import { heightAt } from './heightfield';
import type { StreamingSystem } from './streaming';

export interface RocksHandle {
  group: THREE.Group;
  boulderCount: number;
  pebbleCount: number;
  update(elapsed: number): void;
}

/** 位于（或紧邻）水体中的岩石：供水体着色器做绕流 / 尾流 / 岩石周围泡沫 */
export interface WaterRock {
  x: number;
  y: number;
  z: number;
  /** 水平有效半径（米） */
  r: number;
  kind: 'river' | 'pool' | 'falls';
}

const waterRocks: WaterRock[] = [];

/** 获取本轮场景生成的水中 / 水边岩石列表（createWater 在其后创建时用于烘焙绕流贴图） */
export function getWaterRocks(): WaterRock[] {
  return waterRocks;
}

type RGB = [number, number, number];

/** 生成一块不规则岩石的基础几何体（扁平棱面，底部压平） */
function makeRockGeometry(seed: number, detail: number, opts: { ySquash?: number; flatBase?: number; noiseAmp?: number } = {}): THREE.BufferGeometry {
  const ySquash = opts.ySquash ?? 0.82;
  const flatBase = opts.flatBase ?? 0.52;
  const noiseAmp = opts.noiseAmp ?? 1.05;
  const base = new THREE.IcosahedronGeometry(1, detail);
  const geo = base.index ? base.toNonIndexed() : base;
  const pos = geo.getAttribute('position');
  const uv = geo.getAttribute('uv');
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
    const n1 = fbm(v.x * 1.35 + seed * 0.17, v.z * 1.35 + v.y * 0.95 - seed * 0.09, 3, seed);
    const n2 = fbm(v.x * 3.2 - seed * 0.31, v.y * 3.0 + v.z * 2.4, 2, seed + 17);
    const ridge = 1 - Math.abs(n1 * 2 - 1);
    let radial = 1 + (n1 - 0.5) * noiseAmp + (n2 - 0.5) * 0.34 + (0.5 - ridge) * 0.28;
    radial = clamp(radial, 0.55, 1.5);
    v.multiplyScalar(radial);
    v.y *= ySquash;
    if (v.y < -flatBase) {
      v.y = -flatBase + (v.y + flatBase) * 0.12;
    }
    // 稍微压扁顶部，像被风化
    if (v.y > 0.65) v.y = 0.65 + (v.y - 0.65) * 0.72;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  if (uv) {
    for (let i = 0; i < uv.count; i++) {
      uv.setXY(i, uv.getX(i) * 2.4, uv.getY(i) * 1.7);
    }
  }
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  geo.computeBoundingBox();
  return geo;
}

interface RockItem {
  matrix: THREE.Matrix4;
  color: THREE.Color;
}

/** 瀑布后的岩壁：沿崖线弯曲、带层理和凸起的主视觉岩面 */
function buildCliffWall(tex: TextureSet): THREE.Mesh {
  const nx = 78;
  const nv = 20;
  const x0 = -112;
  const x1 = 36;
  const cols = nx + 1;
  const rows = nv + 1;
  const positions = new Float32Array(cols * rows * 3);
  const colors = new Float32Array(cols * rows * 3);
  const uvs = new Float32Array(cols * rows * 2);
  const indices: number[] = [];

  for (let ix = 0; ix < cols; ix++) {
    const x = lerp(x0, x1, ix / nx);
    const cz = cliffLineZ(x);
    const topZ = cz - 2.2;
    const baseZ = cz + 11.8;
    const bottomY = heightAt(x, baseZ) - 2.2;
    const topY = heightAt(x, topZ) + 1.0;
    for (let iv = 0; iv < rows; iv++) {
      const v = iv / nv;
      let y = lerp(bottomY, topY, v) + (fbm(x * 0.17 + 1.3, v * 5.2 + 0.4, 3, 881) - 0.5) * (1.9 + 1.4 * Math.sin(v * Math.PI));
      // 岩壁整体紧贴在地形崖面之前，并在顶端收回到崖口后方
      const zTerr = lerp(cz + 11.3, cz + 0.8, v);
      const frontBias = 2.8 * (1 - smoothstep(0.5, 0.9, v)) - 3.8 * smoothstep(0.86, 1.0, v);
      let z = zTerr + frontBias;
      // 层理台阶
      const layer = Math.sin(v * 25 + fbm(x * 0.11, 0.5, 2, 883) * 6.0);
      z += layer * 0.55 * Math.sin(Math.min(1, v * 1.15) * Math.PI);
      // 瀑布正下方的岩体凸起
      const bulge = Math.exp(-(((x + 42) / 10.5) ** 2)) * 2.35 * Math.sin(Math.PI * clamp(v, 0, 1));
      z += bulge;
      // 岩块凹凸（顶部收敛，避免顶缘翘出崖口）
      z += (fbm(x * 0.23 + 4.2, v * 6.8 + 2.1, 4, 887) - 0.5) * 2.1 * (1 - 0.75 * smoothstep(0.82, 1.0, v));
      y += (fbm(x * 0.32, v * 9.0, 2, 893) - 0.5) * 0.8;
      if (iv === nv) {
        z = topZ - 4.5;
        y -= 1.2;
      }
      if (iv === 0) y -= 1.5;
      const idx = (iv * cols + ix) * 3;
      positions[idx] = x;
      positions[idx + 1] = y;
      positions[idx + 2] = z;

      // 颜色：岩石底色、裂隙、湿润与苔藓
      const crag = fbm(x * 0.16 + 0.7, v * 4.6 + 3.1, 3, 899);
      const base = 0.76 + (crag - 0.5) * 0.38 + (fbm(x * 0.64, v * 16.0, 2, 901) - 0.5) * 0.16;
      let r = base * 1.0;
      let g = base * 0.965;
      let b = base * 0.91;
      const wet =
        Math.exp(-(((x + 42) / 13) ** 4)) * (1 - 0.45 * v) +
        (1 - smoothstep(0.0, 32, 0)) * 0 +
        (1 - smoothstep(0.0, 0.28, v)) * 0.32 +
        Math.exp(-(((x - (WATERFALL.x + 3)) / 20) ** 2)) * (1 - smoothstep(0.1, 0.5, v)) * 0.3;
      const wetC = clamp(wet, 0, 1);
      r *= 1 - 0.4 * wetC;
      g *= 1 - 0.36 * wetC;
      b *= 1 - 0.27 * wetC;
      const mossN = fbm(x * 0.135 - 5.1, v * 3.9 + 2.2, 3, 907) * 0.75 + smoothstep(0.3, 0.9, v) * 0.25;
      const moss = smoothstep(0.54, 0.74, mossN) * (1 - wetC * 0.85) * (0.3 + 0.55 * smoothstep(0.1, 0.9, v));
      r = lerp(r, 0.4 + crag * 0.15, moss);
      g = lerp(g, 0.56 + crag * 0.14, moss);
      b = lerp(b, 0.26, moss);
      colors[idx] = r;
      colors[idx + 1] = g;
      colors[idx + 2] = b;

      uvs[(iv * cols + ix) * 2] = x / 8.5;
      uvs[(iv * cols + ix) * 2 + 1] = (v * 18 + crag * 2.4) / 8.0;
    }
  }
  for (let iv = 0; iv < nv; iv++) {
    for (let ix = 0; ix < nx; ix++) {
      const a = iv * cols + ix;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  // 性能：崖壁占画面面积大，使用 Lambert（贴图 + 顶点色已烘焙裂隙/湿润/苔藓）替代 PBR + envMap + bump，
  // 与头顶向下的光照下观感接近，但省去整面岩壁的 PBR 环境采样
  const mat = new THREE.MeshLambertMaterial({
    map: tex.groundRock,
    vertexColors: true,
    color: 0xe9e4dc,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'waterfall-cliff-wall';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// 洞穴内部暗面
const caveDarkMat = new THREE.ShaderMaterial({
  uniforms: { uTime: { value: 0 } },
  vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
    uniform float uTime;
    varying vec2 vUv;
    void main() {
      vec2 p = (vUv - 0.5) * 2.0;
      float d = length(vec2(p.x, p.y * 0.85));
      vec3 c = mix(vec3(0.001, 0.001, 0.0015), vec3(0.03, 0.025, 0.02), smoothstep(0.25, 1.05, d));
      // 洞穴深处隐约的冷光
      float gl = exp(-d * 3.4) * (0.45 + 0.12 * sin(uTime * 0.6));
      c += vec3(0.012, 0.032, 0.042) * gl;
      gl_FragColor = vec4(c, 1.0);
    }
  `,
  side: THREE.FrontSide,
});

export function createRocks(scene: THREE.Scene, tex: TextureSet, colliders: ColliderGrid, streaming: StreamingSystem): RocksHandle {
  const group = new THREE.Group();
  group.name = 'rocks';
  scene.add(group);
  const rng = new RNG(770077);
  waterRocks.length = 0;

  // 岩石几何变体
  const rockGeos = [
    makeRockGeometry(11, 2, { ySquash: 0.85, flatBase: 0.5 }),
    makeRockGeometry(23, 2, { ySquash: 0.72, flatBase: 0.46, noiseAmp: 1.25 }),
    makeRockGeometry(37, 2, { ySquash: 1.05, flatBase: 0.55, noiseAmp: 0.9 }),
    makeRockGeometry(41, 2, { ySquash: 0.66, flatBase: 0.42, noiseAmp: 1.15 }),
    makeRockGeometry(59, 1, { ySquash: 0.8, flatBase: 0.45, noiseAmp: 0.95 }),
    makeRockGeometry(67, 2, { ySquash: 0.95, flatBase: 0.5, noiseAmp: 1.1 }),
  ];
  const buckets: RockItem[][] = rockGeos.map(() => []);
  const rockMat = new THREE.MeshStandardMaterial({
    map: tex.groundRock,
    bumpMap: tex.groundRock,
    bumpScale: 1.6,
    vertexColors: false,
    // 略降低粗糙度 / 提高环境反射，让瀑布与水潭边的湿润岩石更有水光
    roughness: 0.88,
    metalness: 0.0,
    color: 0xc9c9c7,
    envMapIntensity: 0.36,
  });

  let boulderCount = 0;
  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const euler = new THREE.Euler();

  const addRock = (
    x: number,
    y: number,
    z: number,
    sx: number,
    sy: number,
    sz: number,
    rotY: number,
    tiltX: number,
    tiltZ: number,
    color: RGB,
    variant?: number,
    collide = false,
  ) => {
    const vi = clamp(variant ?? rng.int(0, rockGeos.length - 1), 0, rockGeos.length - 1);
    euler.set(tiltX, rotY, tiltZ, 'YXZ');
    dummy.position.set(x, y, z);
    dummy.quaternion.setFromEuler(euler);
    dummy.scale.set(sx, sy, sz);
    dummy.updateMatrix();
    // 瀑布 / 水潭 / 河道中的岩石：湿润压暗并偏冷青，同时记录为水体绕流障碍物
    const pmA = poolMetric(x, z);
    const rqA = river.query(x, z);
    const fallDist = Math.hypot(x - WATERFALL.x, z - (WATERFALL.baseZ + 1.2));
    let rk: WaterRock['kind'] | null = null;
    if (fallDist < 19 && pmA.r < pmA.edge + 5) rk = 'falls';
    else if (pmA.r < pmA.edge + 0.6) rk = 'pool';
    else if (rqA.dist < rqA.halfWidth * 1.05 + 0.4) rk = 'river';
    let cr = color[0];
    let cg = color[1];
    let cb = color[2];
    if (rk === 'falls' || rk === 'pool') {
      // 湿润巨岩：压暗 ~16%，略偏冷青
      cr *= 0.8;
      cg *= 0.875;
      cb *= 0.95;
    } else if (rk === 'river') {
      cr *= 0.9;
      cg *= 0.94;
      cb *= 0.98;
    }
    tmpColor.setRGB(cr, cg, cb);
    buckets[vi].push({ matrix: dummy.matrix.clone(), color: tmpColor.clone() });
    boulderCount++;
    if (rk) {
      const surfY = rk === 'river' ? rqA.surfaceY : POOL.waterY;
      if (y - sy * 0.35 < surfY + 1.4) {
        waterRocks.push({ x, y, z, r: Math.max(sx, sz) * 0.82, kind: rk });
      }
    }
    if (collide && Math.hypot(x, z) < 216 && Math.hypot(x - WORLD.spawn.x, z - WORLD.spawn.z) > 2) {
      colliders.addCircle(x, z, Math.max(sx, sz) * 0.72);
    }
  };

  const rockColor = (rx: number, rz: number, wet = 0, moss = 0.35): RGB => {
    const n = fbm(rx * 0.08, rz * 0.08, 2, 77);
    const v = 0.78 + (n - 0.5) * 0.36;
    const m = clamp(moss * (0.5 + fbm(rx * 0.03, rz * 0.03, 2, 79)), 0, 0.8);
    const w = 1 - wet * 0.42;
    // 冷灰岩色，苔藓处偏深绿；湿润处压暗
    return [lerp(v * 0.96, 0.34, m) * w, lerp(v * 0.98, 0.54, m) * w, lerp(v * 1.0, 0.3, m) * w * 1.03];
  };

  // ---------------------------------------------------------------------
  // 瀑布与水潭周围的湿润巨岩
  // ---------------------------------------------------------------------
  // 瀑布落点两侧与底部
  const fallBaseRocks: [number, number, number, number][] = [
    [-48.2, -135.0, 2.3, 3.1],
    [-36.0, -134.6, 2.4, 2.9],
    [-52.6, -131.8, 1.9, 2.2],
    [-31.4, -131.2, 2.0, 2.3],
    [-44.4, -132.4, 1.5, 1.4],
    [-39.2, -131.4, 1.3, 1.2],
    [-55.5, -127.5, 1.6, 1.8],
    [-27.2, -127.8, 1.55, 1.7],
    [-48.8, -126.0, 1.1, 1.1],
    [-35.2, -125.6, 1.05, 1.0],
  ];
  for (const [x, z, s, h] of fallBaseRocks) {
    addRock(x, POOL.waterY - 0.55 + h * 0.38, z, s * rng.float(0.9, 1.1), h, s * rng.float(0.85, 1.15), rng.float(0, 6.28), rng.float(-0.15, 0.15), rng.float(-0.15, 0.15), rockColor(x, z, 1.0, 0.12), rng.int(0, 3), false);
  }
  // 水潭边缘石块
  for (let k = 0; k < 18; k++) {
    const a = (k / 18) * Math.PI * 2 + rng.float(-0.22, 0.22);
    // 给南侧河流出口留出缺口
    if (Math.sin(a) > 0.72) continue;
    const pm = { edge: 1 };
    void pm;
    const r = poolMetric(POOL.x, POOL.z).edge;
    const dist = r + rng.float(-0.4, 3.2);
    const x = POOL.x + Math.cos(a) * dist * 1.12;
    const z = POOL.z + Math.sin(a) * dist * 0.98;
    const s = rng.float(1.0, 2.5);
    const sy = s * rng.float(0.7, 1.0);
    const h = heightAt(x, z);
    const inWater = poolMetric(x, z).r < r + 0.5;
    addRock(
      x,
      (inWater ? POOL.waterY - 0.35 : h + 0.1) + sy * 0.18,
      z,
      s,
      sy,
      s * rng.float(0.8, 1.15),
      rng.float(0, 6.28),
      rng.float(-0.15, 0.15),
      rng.float(-0.15, 0.15),
      rockColor(x, z, inWater ? 0.9 : 0.55, 0.45),
      rng.int(0, 5),
      !inWater,
    );
  }
  // 崖顶与瀑布两侧的岩石
  for (let k = 0; k < 22; k++) {
    const x = rng.float(-92, 8);
    const cz = cliffLineZ(x);
    const z = cz - rng.float(1.0, 5.0);
    if (Math.abs(x - WATERFALL.x) < 8.4) continue;
    const s = rng.float(1.6, 4.2);
    const h = heightAt(x, z);
    addRock(x, h + s * 0.35, z, s, s * rng.float(0.75, 1.25), s * rng.float(0.8, 1.2), rng.float(0, 6.28), rng.float(-0.2, 0.2), rng.float(-0.2, 0.2), rockColor(x, z, 0.25, 0.5), undefined, false);
  }
  // 瀑布两侧崖壁前凸出的岩柱
  for (const [x, z, sx, sy, sz] of [
    [-51.5, -143.5, 3.2, 8.5, 3.0],
    [-32.2, -143.0, 3.4, 9.0, 3.2],
    [-56.5, -140.0, 2.8, 6.0, 3.6],
    [-27.0, -139.6, 2.9, 6.4, 3.4],
  ] as [number, number, number, number, number][]) {
    const cz = cliffLineZ(x);
    const base = heightAt(x, cz + 10.5);
    addRock(x, base + sy * 0.32, z, sx, sy, sz, rng.float(-0.3, 0.3), rng.float(-0.08, 0.08), rng.float(-0.08, 0.08), [0.68, 0.68, 0.64], 2, false);
  }

  // ---------------------------------------------------------------------
  // 河谷两岸的石头与浅滩巨石
  // ---------------------------------------------------------------------
  {
    let placed = 0;
    let tries = 0;
    while (placed < 135 && tries < 900) {
      tries++;
      const t = rng.float(0.015, 0.97);
      const s = river.sample(t);
      const perpX = s.tz;
      const perpZ = -s.tx;
      const edge = s.w * 1.05;
      const side = rng.chance(0.5) ? 1 : -1;
      const inWater = rng.chance(0.32);
      const off = inWater ? rng.float(0.5, 0.92) * edge * side : (edge + rng.float(0.3, 6.5)) * side;
      if (inWater && s.d < 1.35) {
        // 只有浅滩才放大石
        continue;
      }
      const x = s.x + perpX * off;
      const z = s.z + perpZ * off;
      if (Math.hypot(x - WORLD.spawn.x, z - WORLD.spawn.z) < 11) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 1.5) continue;
      const size = rng.float(0.35, 1.25) * (inWater ? 0.9 : 1.0);
      const h = heightAt(x, z);
      const y = inWater ? Math.max(h, s.y - s.d * 0.5) + size * 0.22 : h + size * 0.15;
      addRock(
        x,
        y,
        z,
        size,
        size * rng.float(0.65, 1.0),
        size * rng.float(0.8, 1.2),
        rng.float(0, 6.28),
        rng.float(-0.2, 0.2),
        rng.float(-0.2, 0.2),
        rockColor(x, z, inWater ? 0.95 : 0.4, inWater ? 0.25 : 0.55),
        rng.int(0, 5),
        !inWater && size > 0.85,
      );
      placed++;
    }
  }

  // ---------------------------------------------------------------------
  // 山谷巨石群、岩缝与洞穴
  // ---------------------------------------------------------------------
  // 岩缝：两片高耸的岩板之间留出窄缝
  {
    const cx = -90;
    const cz = -68;
    const cy = heightAt(cx, cz);
    const yaw = 0.5;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    // 两片石板沿局部 X 方向排列，中间留 2.6m 缝隙
    addRock(cx - cosY * 3.2, cy + 3.0, cz + sinY * 3.2, 1.7, 8.2, 4.4, yaw + 0.12, 0.05, 0.08, rockColor(cx, cz, 0.2, 0.55), 2, true);
    addRock(cx + cosY * 3.2, cy + 2.6, cz - sinY * 3.2, 1.6, 7.4, 4.0, yaw - 0.08, -0.06, -0.05, rockColor(cx + 5, cz, 0.2, 0.5), 5, true);
    // 缝隙上方的横梁石
    addRock(cx + 0.2, cy + 7.2, cz - 0.2, 4.8, 1.6, 3.0, yaw + 0.3, 0.04, -0.06, rockColor(cx + 3, cz + 2, 0.15, 0.6), 3, false);
    // 周围散落石块
    for (let k = 0; k < 5; k++) {
      const a = rng.float(0, 6.28);
      const r = rng.float(4.5, 8);
      const x = cx + Math.cos(a) * r;
      const z = cz + Math.sin(a) * r;
      const s = rng.float(1.0, 2.0);
      addRock(x, heightAt(x, z) + s * 0.2, z, s, s * 0.8, s * 0.9, rng.float(0, 6.28), 0, 0, rockColor(x, z, 0.15, 0.5), undefined, s > 1.3);
    }
  }

  // 山谷巨石露头
  {
    let clusters = 0;
    let tries = 0;
    while (clusters < 26 && tries < 500) {
      tries++;
      const x = rng.float(-185, -50);
      const z = rng.float(-130, 35);
      const w = biomeWeights(x, z);
      if (w.valley < 0.3) continue;
      const info = river.query(x, z);
      if (info.dist < info.halfWidth * 1.05 + 4.5) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 6) continue;
      if (Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z) < 14) continue;
      if (Math.hypot(x - WORLD.spawn.x, z - WORLD.spawn.z) < 12) continue;
      const cz = cliffLineZ(x);
      if (z > cz - 1.5 && z < cz + 11) continue;
      if (Math.hypot(x + 118, z + 43) < 15) continue;
      const n = rng.int(2, 4);
      for (let k = 0; k < n; k++) {
        const ox = x + rng.float(-3.5, 3.5);
        const oz = z + rng.float(-3.5, 3.5);
        const s = k === 0 ? rng.float(2.2, 4.2) : rng.float(0.9, 2.4);
        const sy = s * rng.float(0.8, 1.35);
        const h = heightAt(ox, oz);
        addRock(ox, h + sy * 0.22, oz, s, sy, s * rng.float(0.78, 1.15), rng.float(0, 6.28), rng.float(-0.16, 0.16), rng.float(-0.16, 0.16), rockColor(ox, oz, 0.15, 0.5), rng.int(0, 5), k === 0 || s > 1.5);
      }
      clusters++;
    }
  }

  // ---------------------------------------------------------------------
  // 森林中的苔藓石块
  // ---------------------------------------------------------------------
  {
    let count = 0;
    let tries = 0;
    while (count < 110 && tries < 1500) {
      tries++;
      const x = rng.float(-225, 225);
      const z = rng.float(-225, 225);
      if (Math.hypot(x, z) > 228) continue;
      const w = biomeWeights(x, z);
      const p = w.deep * 0.8 + w.jungle * 0.75 + w.ancient * 0.65 + w.valley * 0.55 + w.meadow * 0.16 + w.falls * 0.4 + 0.03;
      if (rng.float(0, 1) > p) continue;
      const info = river.query(x, z);
      if (info.dist < info.halfWidth * 1.05 + 0.8) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 2.4) continue;
      if (Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z) < 13) continue;
      if (Math.hypot(x - WORLD.spawn.x, z - WORLD.spawn.z) < 8) continue;
      const s = rng.float(0.4, 1.45);
      const sy = s * rng.float(0.6, 0.95);
      const h = heightAt(x, z);
      addRock(x, h + sy * 0.16, z, s, sy, s * rng.float(0.8, 1.2), rng.float(0, 6.28), rng.float(-0.18, 0.18), rng.float(-0.18, 0.18), rockColor(x, z, 0.2, 0.9), rng.int(0, 5), s > 0.85);
      count++;
    }
  }

  // ---------------------------------------------------------------------
  // 外围山脊上的大岩块
  // ---------------------------------------------------------------------
  for (let k = 0; k < 55; k++) {
    const a = rng.float(0, Math.PI * 2);
    const r = rng.float(170, 244);
    const x = Math.cos(a) * r;
    const z = Math.sin(a) * r;
    if (z > 150 && Math.abs(x) < 80) continue;
    const w = biomeWeights(x, z);
    if (r < 205 && w.meadow > 0.5 && rng.chance(0.6)) continue;
    const s = rng.float(1.5, 4.6);
    const h = heightAt(x, z);
    addRock(x, h + s * 0.15, z, s, s * rng.float(0.8, 1.4), s * rng.float(0.8, 1.2), rng.float(0, 6.28), rng.float(-0.2, 0.2), rng.float(-0.2, 0.2), rockColor(x, z, 0.1, 0.5), rng.int(0, 3), false);
  }

  // ---------------------------------------------------------------------
  // 洞穴：山谷中的天然岩洞
  // ---------------------------------------------------------------------
  const cave = new THREE.Group();
  const caveX = -129;
  const caveZ = -43;
  const caveBaseY = heightAt(caveX, caveZ) - 0.4;
  const caveYaw = Math.PI / 2; // 洞口朝东（+X）
  const CAVE_SCALE = 1.25;
  cave.position.set(caveX, caveBaseY, caveZ);
  cave.rotation.y = caveYaw;
  cave.scale.setScalar(CAVE_SCALE);
  cave.name = 'valley-cave';
  {
    const localToWorld = (lx: number, lz: number): [number, number] => [caveX + (lx * Math.cos(caveYaw) + lz * Math.sin(caveYaw)) * CAVE_SCALE, caveZ + (-lx * Math.sin(caveYaw) + lz * Math.cos(caveYaw)) * CAVE_SCALE];
    // 洞口内部暗面
    const cav = new THREE.Mesh(new THREE.PlaneGeometry(8.4, 8.6, 12, 12), caveDarkMat);
    const cpos = cav.geometry.getAttribute('position');
    for (let i = 0; i < cpos.count; i++) {
      const px = cpos.getX(i);
      const py = cpos.getY(i);
      const rr = Math.sqrt(Math.max(0, 1 - (px / 4.6) ** 2 - (py / 4.8) ** 2));
      cpos.setZ(i, -2.6 * rr);
    }
    cav.geometry.computeVertexNormals();
    cav.position.set(0, 3.4, 0.15);
    cav.scale.set(1, 1, 1);
    cave.add(cav);
    // 洞顶垂下的钟乳石
    const stalactiteGeo = makeRockGeometry(91, 1, { ySquash: 1.8, flatBase: 0.2, noiseAmp: 0.5 });
    for (let k = 0; k < 5; k++) {
      const m = new THREE.Mesh(stalactiteGeo, rockMat);
      m.position.set(rng.float(-1.8, 1.8), rng.float(4.8, 5.6), rng.float(-0.4, 1.1));
      m.scale.set(rng.float(0.22, 0.4), rng.float(0.9, 1.6), rng.float(0.22, 0.4));
      m.rotation.x = Math.PI;
      m.castShadow = true;
      const col = rockColor(caveX + k, caveZ, 0.8, 0.1);
      m.material = rockMat;
      cave.add(m);
      void col;
    }
    // 洞口岩柱、顶梁与侧翼巨石（使用实例桶之外的独立网格）
    const caveRocks: [number, number, number, number, number, number, number, boolean][] = [
      // lx, ly, lz, sx, sy, sz, rotY, collide
      [-3.35, 2.0, 0.9, 2.25, 5.0, 3.2, 0.25, true],
      [3.35, 2.1, 0.9, 2.3, 5.1, 3.2, -0.2, true],
      [0.0, 5.6, 0.7, 5.4, 2.5, 3.4, 0.08, false],
      [-4.9, 3.2, -2.6, 4.2, 6.4, 5.2, 0.6, true],
      [4.9, 3.4, -2.6, 4.2, 6.8, 5.2, -0.5, true],
      [0, 6.9, -3.4, 6.2, 3.0, 4.6, 0.3, false],
      [-2.4, 1.0, -3.5, 3.6, 3.2, 3.0, 0.9, true],
      [2.5, 1.1, -3.6, 3.6, 3.4, 3.0, 2.1, true],
      [-6.2, 1.2, 1.6, 2.6, 3.2, 2.4, 0.3, true],
      [6.3, 1.2, 1.4, 2.8, 3.3, 2.4, 1.1, true],
      [-1.6, 5.4, 2.0, 1.8, 1.5, 1.8, 0.6, false],
      [1.8, 5.3, 2.0, 1.7, 1.4, 1.9, 1.9, false],
    ];
    for (const [lx, ly, lz, sx, sy, sz, ry, coll] of caveRocks) {
      const m = new THREE.Mesh(rockGeos[rng.int(0, 2)], rockMat);
      m.position.set(lx, ly, lz);
      m.scale.set(sx, sy, sz);
      m.rotation.set(rng.float(-0.1, 0.1), ry, rng.float(-0.1, 0.1));
      const col = rockColor(caveX + lx * 3, caveZ + lz, 0.35, 0.5);
      m.material = rockMat;
      m.castShadow = true;
      m.receiveShadow = true;
      cave.add(m);
      void col;
      if (coll) {
        const [wx, wz] = localToWorld(lx, lz);
        colliders.addCircle(wx, wz, Math.max(sx, sz) * 0.66 * CAVE_SCALE);
      }
    }
    // 洞底石板（帮助遮挡穿透的视角）
    const floor = new THREE.Mesh(new THREE.CircleGeometry(4.0, 18), new THREE.MeshStandardMaterial({ color: 0x2a2620, roughness: 1 }));
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(0, 0.15, -0.6);
    floor.receiveShadow = true;
    cave.add(floor);
  }
  scene.add(cave);

  // ---------------------------------------------------------------------
  // 构建岩石实例网格
  // ---------------------------------------------------------------------
  // 巨石注册进流式系统：LOD0 使用 PBR 岩石材质，LOD1 使用低成本 Lambert 材质
  const rockMidMat = new THREE.MeshLambertMaterial({ map: tex.groundRock, color: 0xffffff, vertexColors: true });
  buckets.forEach((items, i) => {
    if (!items.length) return;
    const c0 = streaming.registerCollector(0, `rock-${i}`, rockGeos[i], rockMat, { layer: 0, castShadow: true, receiveShadow: true });
    const c1 = streaming.registerCollector(1, `rock-${i}`, rockGeos[i], rockMidMat, { layer: 0, castShadow: false, receiveShadow: false });
    for (const it of items) {
      const e = it.matrix.elements;
      c0.add(e[12], e[14], it.matrix, it.color);
      c1.add(e[12], e[14], it.matrix, it.color);
    }
  });

  // 瀑布岩壁
  group.add(buildCliffWall(tex));

  // ---------------------------------------------------------------------
  // 河床鹅卵石与溪石（透过水面可见）
  // ---------------------------------------------------------------------
  const pebbleGeo = new THREE.IcosahedronGeometry(1, 0);
  // 让球体更像被水流磨圆的卵石
  {
    const p = pebbleGeo.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const y = p.getY(i);
      p.setY(i, y * (y < 0 ? 0.5 : 0.78));
    }
    pebbleGeo.computeVertexNormals();
  }
  const pebbleMat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const pebbleItems: { matrix: THREE.Matrix4; color: THREE.Color }[] = [];
  const pebblePalette: RGB[] = [
    [0.62, 0.58, 0.5],
    [0.42, 0.4, 0.37],
    [0.74, 0.68, 0.56],
    [0.5, 0.45, 0.36],
    [0.36, 0.38, 0.34],
    [0.68, 0.62, 0.52],
    [0.55, 0.52, 0.44],
  ];
  const addPebble = (x: number, y: number, z: number, s: number, tint?: RGB) => {
    dummy.position.set(x, y, z);
    dummy.rotation.set(rng.float(-0.3, 0.3), rng.float(0, 6.28), rng.float(-0.3, 0.3));
    dummy.scale.set(s * rng.float(0.8, 1.3), s * rng.float(0.5, 0.8), s * rng.float(0.75, 1.15));
    dummy.updateMatrix();
    const c = tint ?? rng.pick(pebblePalette);
    const l = rng.float(0.82, 1.12);
    tmpColor.setRGB(c[0] * l, c[1] * l, c[2] * l);
    pebbleItems.push({ matrix: dummy.matrix.clone(), color: tmpColor.clone() });
  };
  // 河道内鹅卵石
  for (let k = 0; k < 1500; k++) {
    const t = rng.float(0.012, 0.98);
    const s = river.sample(t);
    const edge = s.w * 1.03;
    const side = rng.chance(0.5) ? 1 : -1;
    // 河道中心与近岸都分布
    const u = Math.pow(rng.float(0, 1), 0.72);
    const off = side * u * edge;
    const perpX = s.tz;
    const perpZ = -s.tx;
    const x = s.x + perpX * off + rng.float(-0.4, 0.4);
    const z = s.z + perpZ * off + rng.float(-0.4, 0.4);
    const h = heightAt(x, z);
    const bank = Math.abs(off) > edge * 0.82;
    const size = bank ? rng.float(0.07, 0.2) : rng.float(0.08, 0.3);
    addPebble(x, h + size * 0.18, z, size);
  }
  // 河岸沙地上的散石
  for (let k = 0; k < 420; k++) {
    const t = rng.float(0.01, 0.98);
    const s = river.sample(t);
    const side = rng.chance(0.5) ? 1 : -1;
    const off = side * (s.w * 1.05 + rng.float(0.1, 2.6));
    const x = s.x + s.tz * off + rng.float(-0.5, 0.5);
    const z = s.z - s.tx * off + rng.float(-0.5, 0.5);
    const h = heightAt(x, z);
    addPebble(x, h + 0.03, z, rng.float(0.09, 0.26));
  }
  // 水潭浅水的卵石（湿润偏暗）
  for (let k = 0; k < 300; k++) {
    const a = rng.float(0, Math.PI * 2);
    const u = rng.float(0.4, 0.97);
    const edge = poolMetric(POOL.x + Math.cos(a) * 10, POOL.z + Math.sin(a) * 10).edge;
    const x = POOL.x + Math.cos(a) * edge * u;
    const z = POOL.z + Math.sin(a) * edge * u;
    const h = heightAt(x, z);
    const base = rng.pick(pebblePalette);
    const dark = rng.float(0.55, 0.82);
    addPebble(x, h + 0.05, z, rng.float(0.07, 0.21), [base[0] * dark * 0.92, base[1] * dark * 0.97, base[2] * dark * 1.02]);
  }
  let pebbleCount = 0;
  if (pebbleItems.length) {
    const im = new THREE.InstancedMesh(pebbleGeo, pebbleMat, pebbleItems.length);
    pebbleItems.forEach((it, i) => {
      im.setMatrixAt(i, it.matrix);
      im.setColorAt(i, it.color);
    });
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.castShadow = false;
    im.receiveShadow = true;
    im.computeBoundingSphere();
    im.frustumCulled = true;
    im.name = 'river-pebbles';
    im.layers.set(2);
    group.add(im);
    pebbleCount = pebbleItems.length;
  }

  return {
    group,
    boulderCount,
    pebbleCount,
    update(elapsed: number) {
      caveDarkMat.uniforms.uTime.value = elapsed;
    },
  };
}
