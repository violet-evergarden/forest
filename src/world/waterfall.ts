import * as THREE from 'three';
import { POOL, WATERFALL, cliffLineZ } from './config';
import { heightAt, streamSurfaceY } from './heightfield';
import { EFFECT_LAYER, type RenderPipeline } from '../core/pipeline';
import type { SkyState } from './sky';
import type { TextureSet } from '../vegetation/textures';
import { RNG, clamp, smoothstep } from '../core/noise';
import { isInsidePoolWater } from './waterBounds';
import { envUniforms } from './envUniforms';

export interface WaterfallAudit {
  ok: boolean;
  /** 嵌入岩壁的水帘顶点数（地形高于水帘点 0.35m 以上） */
  sheetInRock: number;
  sheetInRockWorst: number;
  sheetInRockSample: [number, number, number] | null;
  /** 落点越出水潭的水帘底部顶点数 */
  baseOutsidePool: number;
  sheets: number;
  vertices: number;
}

export interface WaterfallHandle {
  group: THREE.Group;
  update(sky: SkyState, pipeline: RenderPipeline, camera: THREE.PerspectiveCamera, elapsed: number): void;
  basePosition: THREE.Vector3;
  audit(): WaterfallAudit;
  particleCount: number;
  parts: number;
}

const sheetVertex = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform vec2 uWindDir;
uniform float uWindBase;
uniform float uWindGust;
uniform float uWindSway;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;
void main() {
  vUv = uv;
  vec3 p = position;
  float hf = uv.y; // 0 顶部 → 1 底部
  // 水帘的横向波动与厚度呼吸：越往下越大、越散
  float w = sin(p.y * 2.1 + uTime * 3.2 + uSeed) * 0.1 + sin(p.y * 4.7 - uTime * 4.4 + p.x * 1.4 + uSeed * 2.0) * 0.055;
  p.z += w * (0.38 + 0.85 * hf) + 0.28 * sin(uv.x * 8.0 + uTime * 1.9 + uSeed) * hf;
  p.x += sin(uv.y * 16.0 + uTime * 2.6 + uSeed) * 0.075 * hf;
  // 风：下落的薄水幕被风轻微吹偏（底部偏移更大）
  float wind = (uWindBase * 0.45 + uWindGust * 0.95) * uWindSway;
  float wk = (0.02 + 0.13 * hf * hf) * wind;
  p.x += uWindDir.x * wk;
  p.z += uWindDir.y * wk;
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorldPos = wp.xyz;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const sheetFragment = /* glsl */ `
uniform float uTime;
uniform float uSeed;
uniform float uOpacity;
uniform float uSpeed;
uniform sampler2D tNoise;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uCamPos;
uniform vec3 uWaterDeep;
uniform vec3 uWaterLight;
uniform float uWeatherCloud;
uniform float uWeatherRain;
varying vec2 vUv;
varying vec3 vWorldPos;
varying vec3 vNormalW;

void main() {
  // 多层不同速度的水流：慢速主体层 + 快速细流层 + 高频飞沫层（纵向拉长）
  float flow = uTime * uSpeed;
  float y = vUv.y;
  vec4 a = texture2D(tNoise, vec2(vUv.x * 1.45 + uSeed * 0.37, y * 0.42 - flow * 0.19));
  vec4 b = texture2D(tNoise, vec2(vUv.x * 3.1 + 0.53 - uSeed * 0.13, y * 0.86 - flow * 0.36 + a.b * 0.09));
  vec4 c = texture2D(tNoise, vec2(vUv.x * 6.4 + 0.21 + uSeed * 0.11, y * 1.9 - flow * 0.72 + b.b * 0.07));
  float body = a.b * 0.52 + b.b * 0.48;
  float streak = smoothstep(0.4, 0.7, body + (b.a - 0.5) * 0.22 + (c.a - 0.5) * 0.12);
  float fineFoam = smoothstep(0.5, 0.82, b.b * 0.5 + a.b * 0.32 + c.b * 0.24 + y * 0.16);
  float fastThreads = smoothstep(0.62, 0.86, c.b * 0.7 + b.b * 0.3);

  // 高度分层：顶部清透水体 → 中段拉丝 → 底部白沫翻涌
  float heightFoam = smoothstep(0.18, 0.98, y);
  vec3 water = mix(uWaterDeep, uWaterLight, smoothstep(0.22, 0.8, body));
  water = mix(water, uWaterLight * 1.22, smoothstep(0.55, 0.15, y) * 0.22);
  vec3 foamCol = vec3(0.62, 0.72, 0.78) * (1.0 - 0.16 * uWeatherCloud - 0.08 * uWeatherRain);
  float foamMix = clamp(streak * (0.46 + 0.44 * heightFoam) + fineFoam * (0.2 + 0.3 * heightFoam) + fastThreads * (0.16 + 0.32 * heightFoam), 0.0, 1.0) * 0.88;
  vec3 col = mix(water, foamCol, foamMix);
  // 底部撞击白沫：随拍打脉动翻涌
  float bottomFoam = smoothstep(0.68, 1.0, y);
  float churn = 0.5 + 0.5 * sin(uTime * 6.5 + vUv.x * 21.0 + uSeed * 3.0);
  col = mix(col, vec3(0.66, 0.755, 0.8) * (1.0 - 0.12 * uWeatherCloud), bottomFoam * (0.34 + 0.34 * fineFoam + 0.12 * churn));

  // 天空环境光 + 逆光散射 + 快速水丝高光
  vec3 skyAmb = mix(uSkyHorizon, uSkyZenith, 0.5);
  float amb = (0.5 + 0.34 * dot(skyAmb, vec3(0.4, 0.5, 0.3))) * (1.0 - 0.2 * uWeatherCloud - 0.12 * uWeatherRain);
  col = col * amb + uSunColor * (0.12 * (0.35 + 0.65 * streak) + 0.1 * fastThreads * (1.0 - y)) * (1.0 - 0.4 * uWeatherCloud);
  float rim = pow(1.0 - abs(dot(normalize(vNormalW), normalize(uCamPos - vWorldPos))), 2.0);
  col += skyAmb * rim * 0.1;

  // 边缘不规则撕裂（复用 b / c 层噪声，不再额外采样）
  float edgeN = (b.b - 0.5) * 0.13 + (c.b - 0.5) * 0.045;
  float ex = vUv.x + edgeN;
  float edgeMask = smoothstep(0.02, 0.075, ex) * smoothstep(0.98, 0.925, ex);
  // 顶部与上流衔接，底部没入水潭
  float vMask = smoothstep(0.0, 0.025, y) * (0.78 + 0.22 * smoothstep(1.0, 0.93, y));
  float alpha = edgeMask * vMask * uOpacity * (0.6 + 0.4 * streak) * mix(0.68, 1.0, smoothstep(0.1, 0.72, y));
  // 顶部更通透，底部更实
  alpha *= mix(0.82, 1.0, smoothstep(0.0, 0.5, y));

  // 雾
  float dist = length(uCamPos - vWorldPos);
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * dist * dist);
  col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));

  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

interface SheetCfg {
  x: number;
  driftX: number;
  lipZ: number;
  baseZ: number;
  topY: number;
  baseY: number;
  topHalf: number;
  baseHalf: number;
  seed: number;
}

function buildSheetGeometry(cfg: SheetCfg): THREE.BufferGeometry {
  const COLS = 21;
  const ROWS = 40;
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];

  // 在高度 y 处，求崖壁表面在 (x, z) 上最靠前的位置（地形高度恰好降到 y - margin 的 z）。
  // 水帘顶点最终取 max(自由落体轨迹, 崖面位置)，从而自动贴着崖壁下垂，不会嵌入岩体。
  const cliffFrontZ = (x: number, y: number, margin: number): number => {
    const cz = cliffLineZ(x);
    const zLow = cz + 0.15; // 崖口（台地顶面）
    const zHigh = cz + 11.5; // 崖脚（水池方向）
    const thr = y - margin;
    if (heightAt(x, zLow) <= thr) return zLow;
    if (heightAt(x, zHigh) > thr) return zHigh;
    let lo = zLow;
    let hi = zHigh;
    for (let k = 0; k < 7; k++) {
      const mid = (lo + hi) * 0.5;
      if (heightAt(x, mid) > thr) lo = mid;
      else hi = mid;
    }
    return hi;
  };

  for (let j = 0; j < ROWS; j++) {
    const s = j / (ROWS - 1);
    const y = cfg.topY - (cfg.topY - cfg.baseY) * Math.pow(s, 1.04);
    const zBase = cfg.lipZ + (cfg.baseZ - cfg.lipZ) * Math.pow(s, 0.62);
    const half = cfg.topHalf + (cfg.baseHalf - cfg.topHalf) * Math.pow(s, 0.72);
    const cx = cfg.x + cfg.driftX * Math.sin(s * 2.4) * s + Math.sin(s * 5.0 + cfg.seed) * 0.25 * s;
    for (let i = 0; i < COLS; i++) {
      const u = i / (COLS - 1);
      const a = u * 2 - 1;
      const x = cx + a * half * (1 + 0.045 * Math.sin(s * 8.0 + cfg.seed));
      const zPath = zBase + 0.62 * (1 - a * a) * (0.35 + 0.65 * s) + 0.22 * Math.sin(s * 13.0 + a * 2.6 + cfg.seed) * Math.sin(Math.PI * clamp(s * 1.05, 0, 1) * 0.9) + 0.95 * smoothstep(0.0, 0.2, s);
      const zRock = cliffFrontZ(x, y, 0.28) + 0.06;
      // 崖脚以下（y 接近潭面）不再受崖面约束
      const z = s > 0.86 ? Math.max(zPath, zRock) : Math.max(zPath, zRock);
      pos.push(x, y, z);
      uv.push(u, s);
    }
  }
  for (let j = 0; j < ROWS - 1; j++) {
    for (let i = 0; i < COLS - 1; i++) {
      const a = j * COLS + i;
      const b = a + 1;
      const c = a + COLS;
      const d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function makeSheetMaterial(seed: number, opacity: number, speed: number, noiseTex: THREE.Texture) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSeed: { value: seed },
      uOpacity: { value: opacity },
      uSpeed: { value: speed },
      tNoise: { value: noiseTex },
      uSunDir: { value: new THREE.Vector3(0.4, 0.3, -0.8) },
      uSunColor: { value: new THREE.Color(1, 0.85, 0.7) },
      uSkyZenith: { value: new THREE.Color(0.1, 0.2, 0.4) },
      uSkyHorizon: { value: new THREE.Color(0.8, 0.7, 0.6) },
      uFogColor: { value: new THREE.Color(0.7, 0.7, 0.65) },
      uFogDensity: { value: 0.004 },
      uCamPos: { value: new THREE.Vector3() },
      uWaterDeep: { value: new THREE.Color(0.03, 0.095, 0.13) },
      uWaterLight: { value: new THREE.Color(0.15, 0.33, 0.41) },
      uWindDir: envUniforms.uWindDir,
      uWindBase: envUniforms.uWindBase,
      uWindGust: envUniforms.uWindGust,
      uWindSway: envUniforms.uWindSway,
      uWeatherCloud: envUniforms.uWeatherCloud,
      uWeatherRain: envUniforms.uWeatherRain,
    },
    vertexShader: sheetVertex,
    fragmentShader: sheetFragment,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    fog: false,
  });
}

// ---------------------------------------------------------------------------
// 水雾：实例化公告板
// ---------------------------------------------------------------------------

const mistVertex = /* glsl */ `
attribute vec3 aOrigin;
attribute vec4 aParams; // phase, speed, size, alpha
uniform float uTime;
uniform float uNearBoost;
uniform float uSizeScale;
uniform vec2 uWindDir;
uniform float uWindBase;
uniform float uWindGust;
uniform float uWindSway;
uniform float uWeatherRain;
varying vec2 vUv;
varying float vAlpha;
varying float vRot;
void main() {
  vUv = uv;
  float cyc = fract(uTime * 0.055 * aParams.y + aParams.x * 3.71);
  vec3 c = aOrigin;
  c.x += sin(uTime * 0.21 + aParams.x * 19.0) * 2.0 + sin(uTime * 0.37 + aParams.x * 7.0) * 0.7;
  c.z += cos(uTime * 0.17 + aParams.x * 13.0) * 1.6;
  c.y += cyc * 5.8 + sin(uTime * 0.5 + aParams.x * 11.0) * 0.25;
  // 水雾受风影响：随风向漂移，越高飘得越远
  float wind = (uWindBase * 0.45 + uWindGust * 1.05) * uWindSway;
  float lift = 0.3 + cyc * 1.9;
  float wn = sin(aParams.x * 23.0 + uTime * 0.9) * 0.35 + 0.75;
  c.x += uWindDir.x * wind * lift * 2.1 * wn;
  c.z += uWindDir.y * wind * lift * 2.1 * wn;
  float size = aParams.z * (0.6 + cyc * 1.15) * uSizeScale * (1.0 + uWeatherRain * 0.16 + uWindGust * 0.05);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = c + right * position.x * size + up * position.y * size * 0.74;
  float dCam = length(cameraPosition - c);
  vAlpha = aParams.w * smoothstep(0.0, 0.16, cyc) * smoothstep(1.0, 0.68, cyc);
  vAlpha *= smoothstep(1.0, 3.8, dCam);
  vAlpha *= 1.0 + uNearBoost * 0.55;
  vRot = aParams.x * 6.2831 + uTime * 0.045 * (aParams.x - 0.5) + cyc * 0.4;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const mistFragment = /* glsl */ `
uniform sampler2D tMist;
uniform vec3 uMistColor;
uniform vec3 uSunColor;
uniform float uNearBoost;
uniform float uWeatherRain;
uniform float uWeatherCloud;
uniform float uWeatherFog;
uniform float uFallsProximity;
varying vec2 vUv;
varying float vAlpha;
varying float vRot;
void main() {
  vec2 c = vUv - 0.5;
  float cs = cos(vRot), sn = sin(vRot);
  vec2 ruv = vec2(c.x * cs - c.y * sn, c.x * sn + c.y * cs) + 0.5;
  vec4 tex = texture2D(tMist, ruv);
  // 下雨 / 起雾 / 更靠近瀑布时水雾更浓
  float boost = 1.0 + uWeatherRain * 0.34 + uWeatherFog * 0.2 + uWeatherCloud * 0.08 + uFallsProximity * 0.22;
  float a = tex.a * clamp(vAlpha * boost, 0.0, 1.0);
  vec3 col = uMistColor * (0.84 + 0.16 * uSunColor) * (0.82 + 0.3 * uNearBoost * 0.3);
  float l = dot(col, vec3(0.3, 0.5, 0.2));
  col = mix(col, vec3(l) * vec3(0.9, 0.95, 1.0), clamp(uWeatherRain * 0.45 + uWeatherCloud * 0.2, 0.0, 0.6));
  col += uSunColor * 0.06 * (1.0 - 0.6 * uWeatherCloud - 0.4 * uWeatherRain);
  gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
}
`;

const MIST_COUNT = 120;

function buildMistMesh(tex: TextureSet, rng: RNG, topY: number): THREE.Mesh {
  // 水雾粒子数量与尺寸在优化中缩减（降低大面积半透明 overdraw），同时保持视觉浓度
  const COUNT = MIST_COUNT;
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  const origin = new Float32Array(COUNT * 3);
  const params = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    // 水雾聚集在落点两侧与深潭上方；少量沿瀑布高度升腾
    let ox: number;
    let oz: number;
    let oy: number;
    if (i < 62) {
      // 环状分布在落点两侧与前方，避开瀑布正中
      const a = rng.float(0, Math.PI * 2);
      const rr = rng.float(0.35, 1.0);
      ox = WATERFALL.x + Math.cos(a) * rr * 12.5;
      oz = WATERFALL.baseZ + 2.8 + Math.sin(a) * rr * 8.5;
      if (Math.abs(ox - WATERFALL.x) < 2.8) ox += Math.sign(ox - WATERFALL.x || 1) * 3.4;
      oy = POOL.waterY - 0.3 + rng.float(0, 2.2);
    } else if (i < 92) {
      ox = WATERFALL.x + rng.float(-7.5, 7.5);
      oz = WATERFALL.baseZ + rng.float(-0.8, 3.4);
      oy = POOL.waterY + rng.float(0.6, 4.2);
    } else {
      // 高处飘散的水汽
      ox = WATERFALL.x + rng.float(-13, 13);
      oz = WATERFALL.baseZ + rng.float(-3, 13);
      oy = POOL.waterY + rng.float(8, 21);
    }
    origin[i * 3] = ox;
    origin[i * 3 + 1] = oy;
    origin[i * 3 + 2] = oz;
    params[i * 4] = rng.float(0, 1);
    params[i * 4 + 1] = rng.float(0.65, 1.4);
    params[i * 4 + 2] = i < 62 ? rng.float(4.0, 7.2) : i < 92 ? rng.float(2.4, 4.6) : rng.float(6.0, 10.5);
    params[i * 4 + 3] = i < 62 ? rng.float(0.085, 0.15) : i < 92 ? rng.float(0.065, 0.115) : rng.float(0.035, 0.065);
  }
  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origin, 3));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
  geo.instanceCount = COUNT;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(WATERFALL.x, topY - 6, WATERFALL.baseZ + 3), 40);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      tMist: { value: tex.mist },
      uNearBoost: { value: 0 },
      uSizeScale: { value: 1.0 },
      uMistColor: { value: new THREE.Color(0.82, 0.88, 0.94) },
      uSunColor: { value: new THREE.Color(1, 0.85, 0.7) },
      uWindDir: envUniforms.uWindDir,
      uWindBase: envUniforms.uWindBase,
      uWindGust: envUniforms.uWindGust,
      uWindSway: envUniforms.uWindSway,
      uWeatherRain: envUniforms.uWeatherRain,
      uWeatherCloud: envUniforms.uWeatherCloud,
      uWeatherFog: envUniforms.uWeatherFog,
      uFallsProximity: envUniforms.uFallsProximity,
    },
    vertexShader: mistVertex,
    fragmentShader: mistFragment,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'waterfall-mist';
  mesh.layers.set(EFFECT_LAYER);
  mesh.renderOrder = 13;
  mesh.frustumCulled = true;
  return mesh;
}

// ---------------------------------------------------------------------------
// 飞溅水花
// ---------------------------------------------------------------------------

const splashVertex = /* glsl */ `
attribute vec3 aOrigin;
attribute vec4 aParams; // phase, speed, size, spread
uniform float uTime;
uniform float uNearBoost;
uniform vec2 uWindDir;
uniform float uWindBase;
uniform float uWindGust;
uniform float uWindSway;
varying vec2 vUv;
varying float vAlpha;
void main() {
  vUv = uv;
  float cyc = fract(uTime * aParams.y + aParams.x);
  float tt = cyc * 1.45; // 飞行秒数
  vec3 c = aOrigin;
  c.x += sin(aParams.x * 37.0) * aParams.w * tt;
  c.z += cos(aParams.x * 29.0) * aParams.w * 0.8 * tt;
  c.y += (4.2 + 3.2 * aParams.w) * tt - 4.9 * tt * tt + aParams.w * 28.0 * (cyc * (1.0 - cyc));
  // 风把飞溅的水沫吹向下风方向
  float wind = (uWindBase * 0.4 + uWindGust * 0.9) * uWindSway;
  c.x += uWindDir.x * wind * tt * 1.3;
  c.z += uWindDir.y * wind * tt * 1.3;
  float size = aParams.z * (0.5 + cyc * 1.15) * (1.0 + uNearBoost * 0.15);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  vec3 wp = c + right * position.x * size + up * position.y * size;
  vAlpha = smoothstep(0.0, 0.06, cyc) * smoothstep(1.0, 0.55, cyc);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const splashFragment = /* glsl */ `
uniform sampler2D tGlow;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
uniform float uWeatherCloud;
uniform float uWeatherRain;
varying vec2 vUv;
varying float vAlpha;
void main() {
  float d = texture2D(tGlow, vUv).a;
  vec3 col = mix(vec3(0.86, 0.93, 0.98), uSunColor, 0.28) * (0.8 + 0.4 * uSkyHorizon.g);
  col *= (1.0 - 0.16 * uWeatherCloud - 0.06 * uWeatherRain);
  gl_FragColor = vec4(col, d * vAlpha * 0.62 * (1.0 + 0.18 * uWeatherRain));
}
`;

const SPLASH_COUNT = 240;

function buildSplashMesh(tex: TextureSet, rng: RNG): THREE.Mesh {
  const COUNT = SPLASH_COUNT;
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  const origin = new Float32Array(COUNT * 3);
  const params = new Float32Array(COUNT * 4);
  for (let i = 0; i < COUNT; i++) {
    if (i < 150) {
      // 底部撞击水潭：沿落点宽阔弧线分布的大颗粒水花
      const u = rng.float(-1, 1);
      origin[i * 3] = WATERFALL.x + u * 5.8 + rng.float(-0.6, 0.6);
      origin[i * 3 + 1] = POOL.waterY - 0.2;
      origin[i * 3 + 2] = WATERFALL.baseZ + rng.float(0.2, 3.2);
      params[i * 4] = rng.float(0, 1);
      params[i * 4 + 1] = rng.float(0.55, 1.1);
      params[i * 4 + 2] = rng.float(0.06, 0.17);
      params[i * 4 + 3] = rng.float(0.6, 2.1);
    } else if (i < 200) {
      // 不同高度：沿水帘中上段飞散的小水珠（顶部 / 中段 / 底部密度与大小不同）
      const sy = rng.float(0.0, 1.0);
      const y = POOL.waterY + 1.0 + sy * 23.0;
      const drift = rng.float(-1.0, 1.0);
      origin[i * 3] = WATERFALL.x + drift * (2.8 + (1 - sy) * 1.2);
      origin[i * 3 + 1] = y;
      origin[i * 3 + 2] = WATERFALL.baseZ - 0.35 + (y - POOL.waterY) * -0.62 + drift * drift * 1.1 + rng.float(-0.3, 0.8);
      params[i * 4] = rng.float(0, 1);
      params[i * 4 + 1] = rng.float(0.75, 1.35);
      params[i * 4 + 2] = rng.float(0.035, 0.09);
      params[i * 4 + 3] = rng.float(0.25, 0.8);
    } else {
      // 落点外围更远、更大的水雾状飞沫
      const u = rng.float(-1, 1);
      origin[i * 3] = WATERFALL.x + u * 9.0;
      origin[i * 3 + 1] = POOL.waterY - 0.1;
      origin[i * 3 + 2] = WATERFALL.baseZ + rng.float(0.5, 4.6);
      params[i * 4] = rng.float(0, 1);
      params[i * 4 + 1] = rng.float(0.4, 0.85);
      params[i * 4 + 2] = rng.float(0.05, 0.11);
      params[i * 4 + 3] = rng.float(1.1, 2.6);
    }
  }
  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origin, 3));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
  geo.instanceCount = COUNT;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(WATERFALL.x, POOL.waterY + 11, WATERFALL.baseZ - 4), 26);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      tGlow: { value: tex.glow },
      uNearBoost: { value: 0 },
      uSunColor: { value: new THREE.Color(1, 0.85, 0.7) },
      uSkyHorizon: { value: new THREE.Color(0.8, 0.7, 0.6) },
      uWindDir: envUniforms.uWindDir,
      uWindBase: envUniforms.uWindBase,
      uWindGust: envUniforms.uWindGust,
      uWindSway: envUniforms.uWindSway,
      uWeatherCloud: envUniforms.uWeatherCloud,
      uWeatherRain: envUniforms.uWeatherRain,
    },
    vertexShader: splashVertex,
    fragmentShader: splashFragment,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'waterfall-splash';
  mesh.layers.set(EFFECT_LAYER);
  mesh.renderOrder = 12;
  mesh.frustumCulled = true;
  return mesh;
}

// ---------------------------------------------------------------------------
// 彩虹（水雾中的光谱弧）
// ---------------------------------------------------------------------------

const rainbowFragment = /* glsl */ `
uniform float uTime;
uniform float uStrength;
uniform sampler2D tNoise;
varying vec2 vUv;
vec3 spectral(float t) {
  vec3 c0 = vec3(1.0, 0.18, 0.12);
  vec3 c1 = vec3(1.0, 0.52, 0.12);
  vec3 c2 = vec3(1.0, 0.9, 0.25);
  vec3 c3 = vec3(0.25, 0.95, 0.38);
  vec3 c4 = vec3(0.2, 0.8, 1.0);
  vec3 c5 = vec3(0.25, 0.42, 1.0);
  vec3 c6 = vec3(0.62, 0.32, 1.0);
  float x = t * 6.0;
  if (x < 1.0) return mix(c0, c1, x);
  if (x < 2.0) return mix(c1, c2, x - 1.0);
  if (x < 3.0) return mix(c2, c3, x - 2.0);
  if (x < 4.0) return mix(c3, c4, x - 3.0);
  if (x < 5.0) return mix(c4, c5, x - 4.0);
  return mix(c5, c6, x - 5.0);
}
void main() {
  vec2 p = vUv;
  vec2 c = vec2(p.x, p.y) - vec2(0.5, 0.02);
  float r = length(c);
  float band = smoothstep(0.342, 0.362, r) * smoothstep(0.446, 0.422, r);
  float t = clamp((r - 0.362) / 0.06, 0.0, 1.0);
  float arc = smoothstep(0.015, 0.11, p.x) * smoothstep(0.985, 0.89, p.x);
  float n1 = texture2D(tNoise, p * vec2(0.55, 0.37) + vec2(uTime * 0.013, uTime * 0.008)).b;
  float n2 = texture2D(tNoise, p * vec2(1.1, 0.74) + vec2(-uTime * 0.01, uTime * 0.006)).b;
  float n = n1 * 0.6 + n2 * 0.4;
  float alpha = band * arc * (0.36 + 0.6 * n) * uStrength * smoothstep(0.015, 0.09, r);
  vec3 col = spectral(t) * (0.88 + 0.32 * n);
  gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
}
`;

function buildRainbow(noiseTex: THREE.Texture): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uStrength: { value: 0 }, tNoise: { value: noiseTex } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: rainbowFragment,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(34, 34), mat);
  mesh.name = 'waterfall-rainbow';
  mesh.layers.set(EFFECT_LAYER);
  mesh.renderOrder = 17;
  mesh.position.set(WATERFALL.x + 1.5, POOL.waterY + 9.5, WATERFALL.baseZ + 5.5);
  mesh.frustumCulled = false;
  return mesh;
}

export function createWaterfall(scene: THREE.Scene, tex: TextureSet, noiseTex: THREE.Texture): WaterfallHandle {
  const group = new THREE.Group();
  group.name = 'waterfall';
  scene.add(group);
  const rng = new RNG(330033);
  const baseY = POOL.waterY;
  const topY = streamSurfaceY(-151.7) + 0.012;

  const sheetCfg: { cfg: SheetCfg; opacity: number; speed: number }[] = [
    {
      cfg: { x: WATERFALL.x, driftX: 0.45, lipZ: -151.55, baseZ: -132.35, topY, baseY: baseY - 0.25, topHalf: 3.45, baseHalf: 6.15, seed: 1.7 },
      opacity: 0.94,
      speed: 0.58,
    },
    {
      cfg: { x: WATERFALL.x + 5.15, driftX: -0.2, lipZ: -151.0, baseZ: -131.8, topY: topY - 0.7, baseY: baseY - 0.25, topHalf: 0.85, baseHalf: 1.15, seed: 4.9 },
      opacity: 0.82,
      speed: 0.72,
    },
    {
      cfg: { x: WATERFALL.x - 5.0, driftX: 0.22, lipZ: -151.15, baseZ: -131.95, topY: topY - 1.0, baseY: baseY - 0.25, topHalf: 0.6, baseHalf: 0.85, seed: 8.3 },
      opacity: 0.76,
      speed: 0.68,
    },
  ];
  const sheetMats: THREE.ShaderMaterial[] = [];
  const sheetGeos: { geo: THREE.BufferGeometry; cfg: SheetCfg }[] = [];
  sheetCfg.forEach(({ cfg, opacity, speed }, i) => {
    const geo = buildSheetGeometry(cfg);
    const mat = makeSheetMaterial(cfg.seed, opacity, speed, noiseTex);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = `waterfall-sheet-${i}`;
    mesh.layers.set(EFFECT_LAYER);
    mesh.renderOrder = 11;
    mesh.frustumCulled = true;
    group.add(mesh);
    sheetMats.push(mat);
    sheetGeos.push({ geo, cfg });
  });

  const mist = buildMistMesh(tex, rng, topY);
  group.add(mist);
  const splash = buildSplashMesh(tex, rng);
  group.add(splash);
  const rainbow = buildRainbow(noiseTex);
  group.add(rainbow);

  const basePos = new THREE.Vector3(WATERFALL.x, POOL.waterY + 2, WATERFALL.baseZ + 1.5);
  const tmpDir = new THREE.Vector3();
  const fogTint = new THREE.Color(0.82, 0.88, 0.94);
  let mistVisibleDist = 999;

  // 启动审计：水帘是否嵌入岩壁、落点是否在水潭内
  const runAudit = (): WaterfallAudit => {
    let inRock = 0;
    let worst = 0;
    let sample: [number, number, number] | null = null;
    let outside = 0;
    let vertices = 0;
    for (const { geo } of sheetGeos) {
      const pos = geo.getAttribute('position') as THREE.BufferAttribute;
      const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
      vertices += pos.count;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const h = heightAt(x, z);
        const pen = h - y;
        if (pen > 0.35) {
          inRock++;
          if (pen > worst) {
            worst = pen;
            sample = [x, y, z];
          }
        }
        if (uv.getY(i) > 0.985) {
          // 底部一行：应落入水潭水面范围，且不高于潭面
          if (!isInsidePoolWater(x, z, 0.3) || y > POOL.waterY + 0.15) outside++;
        }
      }
    }
    return {
      ok: inRock === 0 && outside === 0,
      sheetInRock: inRock,
      sheetInRockWorst: +worst.toFixed(3),
      sheetInRockSample: sample,
      baseOutsidePool: outside,
      sheets: sheetGeos.length,
      vertices,
    };
  };

  const handle: WaterfallHandle = {
    group,
    basePosition: basePos,
    particleCount: MIST_COUNT + SPLASH_COUNT,
    parts: group.children.length,
    audit: runAudit,
    update(sky: SkyState, _pipeline: RenderPipeline, camera: THREE.PerspectiveCamera, elapsed: number) {
      const camDist = camera.position.distanceTo(basePos);
      const near = clamp(1 - camDist / 46, 0, 1);
      const sunUp = clamp(sky.sunDir.y * 1.8 + 0.2, 0, 1);

      for (const m of sheetMats) {
        const u = m.uniforms;
        u.uTime.value = elapsed;
        u.uSunDir.value.copy(sky.sunDir);
        u.uSunColor.value.copy(sky.sunColor).multiplyScalar(0.6 + sunUp * 0.5);
        u.uSkyZenith.value.copy(sky.zenith);
        u.uSkyHorizon.value.copy(sky.horizon);
        u.uFogColor.value.copy(sky.fogColor);
        u.uFogDensity.value = sky.fogDensity;
        u.uCamPos.value.copy(camera.position);
      }
      // 远处隐藏高成本水雾与彩虹（远景低成本：只保留水帘与简化水花）
      const showMist = camDist < 118;
      if (mist.visible !== showMist) mist.visible = showMist;
      if (showMist) {
        const mu = (mist.material as THREE.ShaderMaterial).uniforms;
        mu.uTime.value = elapsed;
        mu.uNearBoost.value = near;
        mu.uMistColor.value.copy(sky.horizon).lerp(sky.midSky, 0.45).lerp(fogTint, 0.45);
        mu.uMistColor.value.multiplyScalar(sky.mistBrightness * 0.82);
        mu.uSunColor.value.copy(sky.sunColor);
        mu.uSizeScale.value = 1.0 + near * 0.08;
      }
      mistVisibleDist = camDist;

      const showSplash = camDist < 150;
      if (splash.visible !== showSplash) splash.visible = showSplash;
      if (showSplash) {
        const su = (splash.material as THREE.ShaderMaterial).uniforms;
        su.uTime.value = elapsed;
        su.uNearBoost.value = near;
        su.uSunColor.value.copy(sky.sunColor);
        su.uSkyHorizon.value.copy(sky.horizon);
      }

      // 彩虹：面向镜头，靠近瀑布且天空较亮时显现
      const ru = (rainbow.material as THREE.ShaderMaterial).uniforms;
      ru.uTime.value = elapsed;
      const strength = clamp(1 - camDist / 62, 0, 1) * (0.22 + 0.78 * Math.max(near, 0.3)) * (0.45 + sky.butterfly * 0.4);
      const showRainbow = strength > 0.01 && camDist < 80;
      if (rainbow.visible !== showRainbow) rainbow.visible = showRainbow;
      if (showRainbow) {
        rainbow.quaternion.copy(camera.quaternion);
        rainbow.position.set(WATERFALL.x + 2.0, POOL.waterY + 8.4, WATERFALL.baseZ + 5.2);
        tmpDir.copy(camera.position).sub(basePos);
        const dl = tmpDir.length() || 1;
        const sunFacing = clamp(0.35 + Math.max(0, -(tmpDir.x * sky.sunDir.x + tmpDir.y * sky.sunDir.y + tmpDir.z * sky.sunDir.z) / dl) * 0.65, 0, 1);
        ru.uStrength.value = strength * sunFacing * 0.46 * (1.0 + envUniforms.uWeatherRain.value * 0.3) * (1.0 - 0.45 * envUniforms.uWeatherCloud.value);
      }
    },
  };
  void mistVisibleDist;

  // 启动即审计
  const initialAudit = runAudit();
  if (!initialAudit.ok) {
    console.warn('[WaterBoundary] 瀑布审计发现问题:', JSON.stringify({ inRock: initialAudit.sheetInRock, worst: initialAudit.sheetInRockWorst, sample: initialAudit.sheetInRockSample, baseOutside: initialAudit.baseOutsidePool }));
  } else {
    console.info('[WaterBoundary] 瀑布审计通过：水帘贴合岩壁、落点位于水潭内');
  }

  return handle;
}
