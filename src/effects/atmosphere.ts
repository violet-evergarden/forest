import * as THREE from 'three';
import { RNG, clamp, fbm, smoothstep } from '../core/noise';
import {
  ANCIENT_TREE_POS,
  POOL,
  WATERFALL,
  WORLD,
  biomeWeights,
  cliffLineZ,
  poolMetric,
  river,
} from '../world/config';
import { heightAt } from '../world/heightfield';
import { EFFECT_LAYER } from '../core/pipeline';
import type { SkyState } from '../world/sky';
import type { TextureSet } from '../vegetation/textures';
import { GLSL_NOISE } from '../world/water';
import { envUniforms } from '../world/envUniforms';
import type { AncientTreeHandle } from '../vegetation/ancient';

export interface AtmosphereHandle {
  group: THREE.Group;
  update(sky: SkyState, camera: THREE.PerspectiveCamera, elapsed: number, dt: number): void;
  /** 粒子实例总数（萤火虫 + 花粉 + 蝴蝶 + 鸟 + 落叶）与体积光柱数量 */
  particles: number;
  shafts: number;
}

// ===========================================================================
// 1. 体积光柱（3D 公告板光柱，跟随太阳方向）
// ===========================================================================

const shaftVertex = /* glsl */ `
attribute vec3 aTarget;
attribute vec3 aParams; // height, width, alpha
attribute vec2 aSeed;
uniform float uTime;
uniform vec3 uSunDir;
varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
void main() {
  float h = aParams.x;
  vec3 top = aTarget + uSunDir * (h / max(uSunDir.y, 0.12));
  vec3 bottom = aTarget;
  vec3 axis = bottom - top;
  float t = position.y;
  vec3 center = top + axis * t;
  center.x += sin(uTime * 0.22 + aSeed.x * 12.0 + t * 2.4) * 0.45 * t;
  center.z += cos(uTime * 0.19 + aSeed.y * 10.0 + t * 2.0) * 0.35 * t;
  vec3 viewDir = normalize(cameraPosition - center);
  vec3 side = normalize(cross(axis, viewDir));
  float width = aParams.y * (0.42 + 1.5 * t);
  vec3 wp = center + side * position.x * width;
  float dist = length(cameraPosition - center);
  float flick = 0.62 + 0.38 * sin(uTime * 0.55 + aSeed.x * 21.0);
  vAlpha = aParams.z * flick * smoothstep(1.2, 7.0, dist);
  vUv = vec2(position.x + 0.5, t);
  vSeed = aSeed.x;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const shaftFragment = /* glsl */ `
uniform float uTime;
uniform float uStrength;
uniform vec3 uColor;
varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
${GLSL_NOISE}
void main() {
  float across = vUv.x;
  float along = vUv.y;
  float edge = smoothstep(0.0, 0.34, across) * smoothstep(1.0, 0.66, across);
  float ends = smoothstep(0.0, 0.14, along) * smoothstep(1.0, 0.45, along);
  float n = wNoise(vec2(across * 3.2 + vSeed * 17.0, along * 2.0 - uTime * 0.05));
  float n2 = wNoise(vec2(across * 7.5 + 1.3, along * 4.2 + vSeed * 5.0 + uTime * 0.025));
  float streak = smoothstep(0.22, 0.86, n * 0.62 + n2 * 0.38);
  float a = edge * ends * (0.35 + 0.65 * streak) * vAlpha * uStrength;
  vec3 col = uColor * (0.72 + 0.45 * streak);
  gl_FragColor = vec4(col * a, a);
}
`;

function buildShaftGeometry(targets: { x: number; y: number; z: number; h: number; w: number; a: number }[]): THREE.InstancedBufferGeometry {
  const geo = new THREE.InstancedBufferGeometry();
  // 基础四边形：position.x ∈ [-0.5, 0.5]，position.y = t ∈ [0, 1]
  geo.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, -0.5, 1, 0, 0.5, 1, 0], 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
  geo.setIndex([0, 2, 1, 1, 2, 3]);
  const target = new Float32Array(targets.length * 3);
  const params = new Float32Array(targets.length * 3);
  const seed = new Float32Array(targets.length * 2);
  const rng = new RNG(8181);
  targets.forEach((t, i) => {
    target.set([t.x, t.y, t.z], i * 3);
    params.set([t.h, t.w, t.a], i * 3);
    seed.set([rng.float(0, 1), rng.float(0, 1)], i * 2);
  });
  geo.setAttribute('aTarget', new THREE.InstancedBufferAttribute(target, 3));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 3));
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 2));
  geo.instanceCount = targets.length;
  return geo;
}

// ===========================================================================
// 2. 萤火虫
// ===========================================================================

const fireflyVertex = /* glsl */ `
attribute vec3 aOrigin;
attribute vec4 aParams; // phase, radius, speed, size
uniform float uTime;
varying vec2 vUv;
varying float vGlow;
varying float vPhase;
void main() {
  vUv = uv;
  float t = uTime * aParams.z * 0.45 + aParams.x * 6.2831;
  vec3 c = aOrigin;
  c.x += sin(t) * aParams.y + sin(t * 2.7 + aParams.x * 9.0) * 0.35;
  c.z += cos(t * 1.27 + aParams.x * 4.0) * aParams.y + cos(t * 3.1 + aParams.x * 2.0) * 0.3;
  c.y += sin(t * 1.7 + aParams.x * 11.0) * 0.55;
  float blink = pow(0.5 + 0.5 * sin(uTime * (1.1 + aParams.z * 0.5) + aParams.x * 47.0), 3.0);
  blink = 0.08 + 0.92 * blink;
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float size = aParams.w * (2.9 + 1.45 * blink);
  vec3 wp = c + right * position.x * size + up * position.y * size;
  vGlow = blink;
  vPhase = aParams.x;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const fireflyFragment = /* glsl */ `
uniform sampler2D tGlow;
uniform float uIntensity;
uniform vec3 uColorA;
uniform vec3 uColorB;
varying vec2 vUv;
varying float vGlow;
varying float vPhase;
void main() {
  vec2 c = vUv - 0.5;
  float d = length(c) * 2.0;
  float core = smoothstep(0.26, 0.0, d);
  float halo = smoothstep(1.0, 0.0, d);
  vec3 col = mix(uColorA, uColorB, fract(vPhase * 7.31));
  float a = (core * 1.5 + halo * halo * 0.62) * vGlow * uIntensity;
  gl_FragColor = vec4(col * a, a);
}
`;

function buildFireflies(): THREE.Mesh {
  const rng = new RNG(60061);
  const points: { x: number; y: number; z: number; phase: number; radius: number; speed: number; size: number }[] = [];
  let tries = 0;
  while (points.length < 250 && tries < 9000) {
    tries++;
    const x = rng.float(-215, 215);
    const z = rng.float(-215, 215);
    if (Math.hypot(x, z) > 215) continue;
    const w = biomeWeights(x, z);
    const dAncient = Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z);
    const ancientZone = Math.exp(-(dAncient * dAncient) / (38 * 38));
    const info = river.query(x, z);
    const nearWater = info.dist < info.halfWidth * 1.05 + 6 ? 1 : 0;
    const p = w.deep * 0.85 + w.jungle * 0.62 + ancientZone * 0.75 + w.valley * 0.18 + w.falls * 0.35 + nearWater * 0.2 + 0.015;
    if (rng.float(0, 1) > p) continue;
    const ground = heightAt(x, z);
    // 古树树洞前多一些萤火
    if (dAncient < 16) {
      const a = rng.float(0, Math.PI * 2);
      const r = rng.float(1.5, 11);
      points.push({ x: ANCIENT_TREE_POS.x + Math.cos(a) * r + 4, y: ground + rng.float(0.8, 5.5), z: ANCIENT_TREE_POS.z + Math.sin(a) * r + 3, phase: rng.float(0, 1), radius: rng.float(0.5, 1.6), speed: rng.float(0.6, 1.3), size: rng.float(0.085, 0.145) });
      continue;
    }
    points.push({ x, y: ground + rng.float(0.5, 3.6), z, phase: rng.float(0, 1), radius: rng.float(0.5, 1.8), speed: rng.float(0.5, 1.35), size: rng.float(0.075, 0.135) });
  }
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  const origin = new Float32Array(points.length * 3);
  const params = new Float32Array(points.length * 4);
  points.forEach((p, i) => {
    origin.set([p.x, p.y, p.z], i * 3);
    params.set([p.phase, p.radius, p.speed, p.size], i * 4);
  });
  geo.setAttribute('aOrigin', new THREE.InstancedBufferAttribute(origin, 3));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
  geo.instanceCount = points.length;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      tGlow: { value: null },
      uIntensity: { value: 1 },
      uColorA: { value: new THREE.Color(0xd9ff7a) },
      uColorB: { value: new THREE.Color(0xffe07a) },
    },
    vertexShader: fireflyVertex,
    fragmentShader: fireflyFragment,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.name = 'fireflies';
  mesh.layers.set(EFFECT_LAYER);
  mesh.renderOrder = 15;
  return mesh;
}

// ===========================================================================
// 3. 空气中的花粉 / 微尘（围绕相机循环）
// ===========================================================================

const pollenVertex = /* glsl */ `
attribute vec3 aSeed; // 0..1
attribute vec2 aParams; // size, phase
uniform float uTime;
uniform float uBox;
varying vec2 vUv;
varying float vAlpha;
void main() {
  vUv = uv;
  vec3 drift = vec3(uTime * 0.22, -uTime * 0.06, uTime * 0.11);
  vec3 swirl = vec3(sin(uTime * 0.6 + aSeed.x * 21.0), sin(uTime * 0.45 + aSeed.y * 17.0) * 0.5, cos(uTime * 0.5 + aSeed.z * 19.0)) * 1.3;
  vec3 p = mod(aSeed * uBox + drift + swirl - cameraPosition, uBox) - uBox * 0.5;
  vec3 c = cameraPosition + p;
  // 只保留相机前方和地面以上
  float dist = length(p);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float twinkle = 0.45 + 0.55 * sin(uTime * 1.8 + aParams.y * 18.0);
  float size = aParams.x * (1.0 + twinkle * 0.4);
  vec3 wp = c + right * position.x * size + up * position.y * size;
  vAlpha = twinkle * smoothstep(1.2, 0.6, dist) * smoothstep(uBox * 0.5, uBox * 0.34, dist);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const pollenFragment = /* glsl */ `
uniform float uIntensity;
uniform vec3 uColor;
varying vec2 vUv;
varying float vAlpha;
void main() {
  vec2 c = vUv - 0.5;
  float d = length(c) * 2.0;
  float a = smoothstep(1.0, 0.0, d);
  a = a * a * vAlpha * uIntensity;
  gl_FragColor = vec4(uColor * a, a);
}
`;

function buildPollen(): THREE.Mesh {
  const COUNT = 520;
  const rng = new RNG(71117);
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  const seed = new Float32Array(COUNT * 3);
  const params = new Float32Array(COUNT * 2);
  for (let i = 0; i < COUNT; i++) {
    seed.set([rng.float(0, 1), rng.float(0, 1), rng.float(0, 1)], i * 3);
    params.set([rng.float(0.028, 0.07), rng.float(0, 1)], i * 2);
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 3));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 2));
  geo.instanceCount = COUNT;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uBox: { value: 26.0 },
      uIntensity: { value: 1 },
      uColor: { value: new THREE.Color(1.0, 0.9, 0.68) },
    },
    vertexShader: pollenVertex,
    fragmentShader: pollenFragment,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.name = 'pollen';
  mesh.layers.set(EFFECT_LAYER);
  mesh.renderOrder = 16;
  return mesh;
}

// ===========================================================================
// 4. 蝴蝶
// ===========================================================================

function paintButterflyWing(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const shape = () => {
    ctx.beginPath();
    ctx.moveTo(6, 70);
    ctx.bezierCurveTo(18, 34, 42, 4, 78, 6);
    ctx.bezierCurveTo(116, 8, 126, 40, 112, 58);
    ctx.bezierCurveTo(100, 72, 86, 70, 82, 76);
    ctx.bezierCurveTo(96, 86, 122, 96, 112, 114);
    ctx.bezierCurveTo(100, 126, 48, 124, 24, 102);
    ctx.bezierCurveTo(14, 92, 8, 82, 6, 70);
    ctx.closePath();
  };
  const g = ctx.createRadialGradient(14, 72, 4, 64, 64, 86);
  g.addColorStop(0, 'rgba(240,238,226,1)');
  g.addColorStop(0.55, 'rgba(255,255,250,1)');
  g.addColorStop(1, 'rgba(214,212,205,1)');
  shape();
  ctx.fillStyle = g;
  ctx.fill();
  // 深色翅脉
  ctx.strokeStyle = 'rgba(26,22,22,0.92)';
  ctx.lineCap = 'round';
  const veins: [number, number][][] = [
    [[10, 70], [52, 30], [98, 16]],
    [[12, 72], [60, 46], [116, 38]],
    [[12, 74], [58, 66], [100, 66]],
    [[12, 78], [52, 92], [104, 108]],
    [[12, 82], [40, 104], [74, 118]],
  ];
  veins.forEach((v, i) => {
    ctx.lineWidth = i === 0 ? 3 : 2.4;
    ctx.beginPath();
    ctx.moveTo(v[0][0], v[0][1]);
    ctx.quadraticCurveTo(v[1][0], v[1][1], v[2][0], v[2][1]);
    ctx.stroke();
  });
  // 深色翅缘 + 浅色斑点
  shape();
  ctx.lineWidth = 7;
  ctx.strokeStyle = 'rgba(22,18,20,0.95)';
  ctx.stroke();
  ctx.fillStyle = 'rgba(250,246,230,0.95)';
  const dots: [number, number, number][] = [
    [100, 22, 3.4],
    [112, 38, 2.8],
    [108, 54, 2.5],
    [104, 104, 3.0],
    [88, 114, 2.6],
    [66, 118, 2.4],
  ];
  dots.forEach(([x, y, r]) => {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  return tex;
}

const butterflyVertex = /* glsl */ `
attribute float aWing;
attribute float aPhase;
uniform float uTime;
uniform float uActivity;
varying vec2 vUv;
void main() {
  vUv = uv;
  vec3 p = position;
  float flap = 0.1 + 1.05 * (0.5 + 0.5 * sin(uTime * (9.5 + uActivity * 4.5) + aPhase * 17.0));
  if (aWing > 0.5) {
    float sgn = sign(p.x);
    float ang = sgn * flap;
    float cs = cos(ang), sn = sin(ang);
    // 绕身体轴（Z 轴）扇动，并给一点静止上反角
    float x = p.x * cs;
    float y = p.x * sn * 0.9 + abs(p.x) * 0.18 + p.y;
    p.x = x;
    p.y = y;
  }
  #ifdef USE_INSTANCING
    vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
  #else
    vec4 wp = modelMatrix * vec4(p, 1.0);
  #endif
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const butterflyFragment = /* glsl */ `
uniform sampler2D tWing;
uniform vec3 uSunColor;
uniform vec3 uSkyHorizon;
varying vec2 vUv;
void main() {
  vec4 t = texture2D(tWing, vUv);
  if (t.a < 0.35) discard;
  // 实例颜色已在顶点阶段乘入 vColor? 这里直接用实例色需手动声明
  gl_FragColor = vec4(t.rgb, 1.0);
}
`;

// 蝴蝶材质需要实例色：使用标准 InstancedMesh 提供的 instanceColor，但 ShaderMaterial 不会自动声明，手动加。
const butterflyVertexWithColor = /* glsl */ `
attribute float aWing;
attribute float aPhase;
uniform float uTime;
uniform float uActivity;
varying vec2 vUv;
varying vec3 vTint;
varying float vShade;
void main() {
  vUv = uv;
  vec3 p = position;
  float flap = 0.12 + 1.05 * (0.5 + 0.5 * sin(uTime * (9.5 + uActivity * 4.5) + aPhase * 17.0));
  float shade = 0.82;
  if (aWing > 0.5) {
    float sgn = sign(p.x);
    float ang = sgn * flap;
    float cs = cos(ang), sn = sin(ang);
    float x = p.x * cs;
    float y = p.x * sn * 0.95 + abs(p.x) * 0.16 + p.y;
    p.x = x;
    p.y = y;
    shade = 0.7 + 0.42 * sin(flap) + 0.12 * abs(p.x) * 4.0;
  }
  vShade = shade;
  #ifdef USE_INSTANCING_COLOR
    vTint = instanceColor;
  #else
    vTint = vec3(1.0);
  #endif
  #ifdef USE_INSTANCING
    vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
  #else
    vec4 wp = modelMatrix * vec4(p, 1.0);
  #endif
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const butterflyFragmentColored = /* glsl */ `
uniform sampler2D tWing;
uniform vec3 uSunColor;
uniform vec3 uSkyColor;
uniform float uActivity;
varying vec2 vUv;
varying vec3 vTint;
varying float vShade;
void main() {
  vec4 t = texture2D(tWing, vUv);
  if (t.a < 0.35) discard;
  vec3 col = t.rgb * vTint * (0.45 + 0.65 * vShade) * (0.55 + 0.45 * uSkyColor);
  col += vTint * uSunColor * 0.08 * vShade;
  gl_FragColor = vec4(col, 1.0);
}
`;

function buildButterflyGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const uv: number[] = [];
  const wing: number[] = [];
  const idx: number[] = [];
  // 右翼
  const corners = [
    [0.0, 0.0, 0.11, 0.04, 0.94],
    [0.27, 0.0, 0.14, 0.96, 0.94],
    [0.22, 0.0, -0.12, 0.96, 0.06],
    [0.0, 0.0, -0.1, 0.04, 0.06],
  ];
  corners.forEach(([x, y, z, u, v]) => {
    pos.push(x, y, z);
    uv.push(u, v);
    wing.push(1);
  });
  idx.push(0, 1, 2, 0, 2, 3);
  // 左翼（镜像）
  corners.forEach(([x, y, z, u, v]) => {
    pos.push(-x, y, z);
    uv.push(u, v);
    wing.push(1);
  });
  idx.push(4, 6, 5, 4, 7, 6);
  // 身体（简单细长菱形，翅膀不扇动）
  const body = [
    [0, 0.015, 0.17, 0.1, 0.5],
    [0.022, 0.01, 0.0, 0.1, 0.5],
    [-0.022, 0.01, 0.0, 0.1, 0.5],
    [0, 0.008, -0.16, 0.1, 0.5],
  ];
  // 作为两个小三角面
  pos.push(...body[0].slice(0, 3), ...body[1].slice(0, 3), ...body[3].slice(0, 3));
  uv.push(0.03, 0.5, 0.03, 0.5, 0.03, 0.5);
  wing.push(0, 0, 0);
  idx.push(8, 9, 10);
  pos.push(...body[0].slice(0, 3), ...body[2].slice(0, 3), ...body[3].slice(0, 3));
  uv.push(0.03, 0.5, 0.03, 0.5, 0.03, 0.5);
  wing.push(0, 0, 0);
  idx.push(11, 13, 12);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

interface Butterfly {
  cx: number;
  cz: number;
  cy: number;
  radius: number;
  speed: number;
  phase: number;
  scale: number;
  color: [number, number, number];
}

// ===========================================================================
// 5. 鸟群
// ===========================================================================

const birdVertex = /* glsl */ `
attribute float aWing;
attribute float aPhase;
uniform float uTime;
uniform vec3 uFogColor;
uniform float uFogDensity;
varying vec3 vCol;
varying float vFog;
void main() {
  vec3 p = position;
  float t = uTime * (6.5 + fract(aPhase * 3.7) * 2.5) + aPhase * 31.0;
  float glide = 0.55 + 0.45 * sin(uTime * 0.6 + aPhase * 11.0);
  float flap = (0.15 + 0.75 * sin(t)) * glide + 0.12;
  vCol = vec3(0.1, 0.11, 0.135);
  if (aWing > 0.5) {
    float sgn = sign(p.x);
    float ang = sgn * flap;
    float cs = cos(ang), sn = sin(ang);
    float x = p.x * cs;
    float y = abs(p.x) * sn + p.y;
    p.x = x;
    p.y = y;
    // 翼尖略向后掠
    p.z += abs(x) * 0.28;
    vCol = vec3(0.13, 0.14, 0.17) * (0.8 + 0.3 * abs(p.x));
  }
  #ifdef USE_INSTANCING
    vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
  #else
    vec4 wp = modelMatrix * vec4(p, 1.0);
  #endif
  float d = length(wp.xyz - cameraPosition);
  vFog = clamp(1.0 - exp(-uFogDensity * uFogDensity * d * d), 0.0, 1.0);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const birdFragment = /* glsl */ `
uniform vec3 uFogColor;
uniform vec3 uSkyHorizon;
varying vec3 vCol;
varying float vFog;
void main() {
  vec3 col = vCol * (0.7 + 0.6 * uSkyHorizon);
  col = mix(col, uFogColor, vFog * 0.85);
  gl_FragColor = vec4(col, 1.0);
}
`;

function buildBirdGeometry(): THREE.BufferGeometry {
  const pos: number[] = [];
  const wing: number[] = [];
  const idx: number[] = [];
  const push = (x: number, y: number, z: number, w: number) => {
    pos.push(x, y, z);
    wing.push(w);
    return pos.length / 3 - 1;
  };
  // 右翼
  const a = push(0.03, 0, 0.1, 1);
  const b = push(0.62, 0.04, -0.08, 1);
  const c = push(0.42, 0.02, -0.24, 1);
  const d = push(0.05, 0, -0.12, 1);
  idx.push(a, d, b, b, d, c);
  // 左翼
  const e = push(-0.03, 0, 0.1, 1);
  const f = push(-0.62, 0.04, -0.08, 1);
  const g = push(-0.42, 0.02, -0.24, 1);
  const h = push(-0.05, 0, -0.12, 1);
  idx.push(e, f, h, f, g, h);
  // 身体
  const p0 = push(0, 0.02, 0.24, 0);
  const p1 = push(0.07, 0, 0.02, 0);
  const p2 = push(0, 0.02, -0.32, 0);
  const p3 = push(-0.07, 0, 0.02, 0);
  idx.push(p0, p2, p1, p0, p3, p2);
  // 尾羽
  const t0 = push(0, 0.02, -0.28, 1);
  const t1 = push(0.09, 0.04, -0.48, 1);
  const t2 = push(-0.09, 0.04, -0.48, 1);
  idx.push(t0, t2, t1);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 1));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

// ===========================================================================
// 6. 飘落的树叶（CPU 模拟，实例化）
// ===========================================================================

interface FallingLeaf {
  pos: THREE.Vector3;
  fallSpeed: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  spinAxis: THREE.Vector3;
  spinSpeed: number;
  scale: number;
  yaw: number;
  /** 固定的活跃优先级（0..1）：风力越大，越多叶子参与飘落 */
  rank: number;
  /** 当前淡入淡出系数（0=隐藏，1=完全显示） */
  fade: number;
}

export function createAtmosphere(
  scene: THREE.Scene,
  tex: TextureSet,
  ancient: AncientTreeHandle,
  sunShaftTargets: { x: number; y: number; z: number; h: number; w: number; a: number }[],
): AtmosphereHandle {
  const group = new THREE.Group();
  group.name = 'atmosphere';
  scene.add(group);
  const rng = new RNG(40404);

  // ---- 光柱 ----
  const shaftMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(0.4, 0.3, -0.8) },
      uStrength: { value: 0.9 },
      uColor: { value: new THREE.Color(1, 0.82, 0.55) },
    },
    vertexShader: shaftVertex,
    fragmentShader: shaftFragment,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const shaftMesh = new THREE.Mesh(buildShaftGeometry(sunShaftTargets), shaftMat);
  shaftMesh.frustumCulled = false;
  shaftMesh.layers.set(EFFECT_LAYER);
  shaftMesh.renderOrder = 14;
  shaftMesh.name = 'sun-shafts';
  group.add(shaftMesh);

  // ---- 萤火虫 ----
  const fireflies = buildFireflies();
  (fireflies.material as THREE.ShaderMaterial).uniforms.tGlow.value = tex.glow;
  group.add(fireflies);

  // ---- 花粉 / 微尘 ----
  const pollen = buildPollen();
  group.add(pollen);

  // ---- 蝴蝶 ----
  const butterflyCount = 30;
  const butterflyGeo = buildButterflyGeometry();
  const butterflyMat = new THREE.ShaderMaterial({
    // 通过 onBeforeCompile 之前的自定义编译宏启用 USE_INSTANCING_COLOR
    uniforms: {
      uTime: { value: 0 },
      uActivity: { value: 1 },
      tWing: { value: null },
      uSunColor: { value: new THREE.Color(1, 0.9, 0.7) },
      uSkyColor: { value: new THREE.Color(1, 1, 1) },
    },
    vertexShader: butterflyVertexWithColor,
    fragmentShader: butterflyFragmentColored,
    side: THREE.DoubleSide,
    fog: false,
  });
  const wingTex = paintButterflyWing();
  butterflyMat.uniforms.tWing.value = wingTex;
  const butterflies = new THREE.InstancedMesh(butterflyGeo, butterflyMat, butterflyCount);
  butterflies.name = 'butterflies';
  butterflies.layers.set(2);
  butterflies.frustumCulled = false;
  butterflies.castShadow = false;
  butterflies.receiveShadow = false;
  const bPhase = new Float32Array(butterflyCount);
  const bData: Butterfly[] = [];
  const bPalette: [number, number, number][] = [
    [1.0, 0.45, 0.08],
    [0.98, 0.78, 0.18],
    [0.22, 0.46, 1.0],
    [0.95, 0.92, 0.82],
    [0.95, 0.42, 0.62],
    [0.35, 0.72, 0.95],
  ];
  {
    const tmp = new THREE.Color();
    let placedB = 0;
    let tries = 0;
    while (placedB < butterflyCount && tries < 1500) {
      tries++;
      let x: number;
      let z: number;
      if (placedB < 12) {
        // 出生点附近的草甸花丛
        const a = rng.float(0, Math.PI * 2);
        const rr = rng.float(5, 34);
        x = WORLD.spawn.x + Math.cos(a) * rr;
        z = WORLD.spawn.z + Math.sin(a) * rr - 6;
        if (Math.hypot(x, z) > 228) continue;
      } else {
        x = rng.float(-200, 200);
        z = rng.float(-200, 200);
        if (Math.hypot(x, z) > 215) continue;
      }
      const w = biomeWeights(x, z);
      if (placedB >= 12) {
        const p = w.meadow * 0.75 + w.jungle * 0.55 + w.ancient * 0.45 + w.falls * 0.35 + w.valley * 0.25 + w.deep * 0.12 + 0.02;
        if (rng.float(0, 1) > p) continue;
      }
      const info = river.query(x, z);
      if (info.dist < info.halfWidth * 1.05 + 0.8) continue;
      const pm = poolMetric(x, z);
      if (pm.r < pm.edge + 1.2) continue;
      const ground = heightAt(x, z);
      const color = bPalette[rng.int(0, bPalette.length - 1)];
      const l = rng.float(0.85, 1.12);
      bData.push({
        cx: x,
        cz: z,
        cy: ground,
        radius: rng.float(0.9, 2.6),
        speed: rng.float(0.45, 0.95),
        phase: rng.float(0, Math.PI * 2),
        scale: rng.float(0.75, 1.35),
        color,
      });
      bPhase[placedB] = rng.float(0, 1);
      tmp.setRGB(color[0] * l, color[1] * l, color[2] * l);
      butterflies.setColorAt(placedB, tmp);
      placedB++;
    }
    butterflies.count = placedB;
    bData.length = placedB;
  }
  butterflyGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(bPhase, 1));
  if (butterflies.instanceColor) butterflies.instanceColor.needsUpdate = true;
  group.add(butterflies);

  // ---- 鸟群 ----
  const birdCount = 26;
  const birdGeo = buildBirdGeometry();
  const birdPhase = new Float32Array(birdCount);
  for (let i = 0; i < birdCount; i++) birdPhase[i] = rng.float(0, 1);
  birdGeo.setAttribute('aPhase', new THREE.InstancedBufferAttribute(birdPhase, 1));
  const birdMat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFogColor: { value: new THREE.Color(0.8, 0.8, 0.75) },
      uFogDensity: { value: 0.004 },
      uSkyHorizon: { value: new THREE.Color(1, 0.9, 0.8) },
    },
    vertexShader: birdVertex,
    fragmentShader: birdFragment,
    side: THREE.DoubleSide,
    fog: false,
  });
  const birds = new THREE.InstancedMesh(birdGeo, birdMat, birdCount);
  birds.name = 'birds';
  birds.frustumCulled = false;
  birds.layers.set(2);
  birds.castShadow = false;
  group.add(birds);
  interface Flock {
    cx: number;
    cy: number;
    cz: number;
    radius: number;
    speed: number;
    dir: number;
    phase: number;
    size: number;
  }
  const flocks: Flock[] = [
    { cx: 20, cy: 56, cz: -30, radius: 52, speed: 0.11, dir: 1, phase: 0.4, size: 1.0 },
    { cx: -70, cy: 52, cz: -70, radius: 36, speed: 0.14, dir: -1, phase: 2.1, size: 0.9 },
    { cx: 74, cy: 50, cz: 48, radius: 44, speed: 0.1, dir: 1, phase: 4.2, size: 0.95 },
  ];
  const birdOffsets: { flock: number; back: number; side: number; up: number; scale: number }[] = [];
  for (let i = 0; i < birdCount; i++) {
    const f = i < 9 ? 0 : i < 17 ? 1 : 2;
    const idx = f === 0 ? i : f === 1 ? i - 9 : i - 17;
    const row = Math.floor(idx / 2) + 1;
    const side = idx === 0 ? 0 : idx % 2 === 0 ? 1 : -1;
    birdOffsets.push({ flock: f, back: row * 2.2 + rng.float(-0.4, 0.4), side: side * row * 1.9 + rng.float(-0.3, 0.3), up: rng.float(-0.8, 0.8), scale: rng.float(0.8, 1.25) });
  }
  void birdCount;
  const birdDummy = new THREE.Object3D();
  const birdPos = new THREE.Vector3();
  const birdPosAhead = new THREE.Vector3();

  // ---- 落叶 ----
  const leafCount = 72;
  const leafGeo = new THREE.PlaneGeometry(0.24, 0.3, 2, 2);
  {
    const p = leafGeo.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i);
      const y = p.getY(i);
      p.setZ(i, x * x * 1.6 + y * y * 0.8);
    }
    leafGeo.computeVertexNormals();
  }
  const leafMat = new THREE.MeshStandardMaterial({
    map: tex.singleLeaf,
    alphaTest: 0.35,
    side: THREE.DoubleSide,
    roughness: 0.82,
    metalness: 0,
    color: 0xffffff,
    envMapIntensity: 0.6,
  });
  const leaves = new THREE.InstancedMesh(leafGeo, leafMat, leafCount);
  leaves.name = 'falling-leaves';
  leaves.layers.set(2);
  leaves.frustumCulled = false;
  leaves.castShadow = false;
  leaves.receiveShadow = false;
  const leafPalette: [number, number, number][] = [
    [0.95, 0.62, 0.14],
    [0.9, 0.38, 0.09],
    [0.72, 0.2, 0.07],
    [0.82, 0.72, 0.18],
    [0.55, 0.62, 0.2],
    [0.98, 0.78, 0.28],
  ];
  const leafStates: FallingLeaf[] = [];
  const leafTmp = new THREE.Color();
  for (let i = 0; i < leafCount; i++) {
    const c = leafPalette[rng.int(0, leafPalette.length - 1)];
    const l = rng.float(0.82, 1.08);
    leafTmp.setRGB(c[0] * l, c[1] * l, c[2] * l);
    leaves.setColorAt(i, leafTmp);
    leafStates.push({
      pos: new THREE.Vector3(0, -100, 0),
      fallSpeed: rng.float(0.55, 1.15),
      swayAmp: rng.float(0.5, 1.4),
      swayFreq: rng.float(0.6, 1.4),
      phase: rng.float(0, 12),
      spinAxis: new THREE.Vector3(rng.float(-1, 1), rng.float(-0.4, 0.4), rng.float(-1, 1)).normalize(),
      spinSpeed: rng.float(0.8, 2.4),
      scale: rng.float(0.8, 1.5),
      yaw: rng.float(0, 6.28),
      rank: rng.float(0, 1),
      fade: 1,
    });
  }
  if (leaves.instanceColor) leaves.instanceColor.needsUpdate = true;
  group.add(leaves);

  const leafDummy = new THREE.Object3D();
  let leafInit = false;
  const respawnLeaf = (lf: FallingLeaf, cam: THREE.Camera, initial: boolean) => {
    const a = rng.float(0, Math.PI * 2);
    const rr = rng.float(4, 26);
    const x = cam.position.x + Math.cos(a) * rr;
    const z = cam.position.z + Math.sin(a) * rr;
    const gy = heightAt(x, z);
    const y = initial ? gy + rng.float(2, 18) : cam.position.y + rng.float(7, 17);
    lf.pos.set(x, Math.max(gy + 0.5, y), z);
    lf.phase = rng.float(0, 12);
  };

  const tmpColors = new THREE.Color();
  // 预分配颜色常量（避免每帧 new THREE.Color 造成 GC）
  const colShaftWarm = new THREE.Color(1.0, 0.86, 0.62);
  const colPollenWarm = new THREE.Color(1.0, 0.92, 0.72);
  const colWhite = new THREE.Color(1, 1, 1);

  const update = (sky: SkyState, camera: THREE.PerspectiveCamera, elapsed: number, dt: number) => {
    const sunDir = sky.sunDir;
    // ---- 统一环境状态（风 / 天气）----
    const windDirX = envUniforms.uWindDir.value.x;
    const windDirZ = envUniforms.uWindDir.value.y;
    const windStrength = envUniforms.uWindStrength.value;
    const windBase = envUniforms.uWindBase.value;
    const windGust = envUniforms.uWindGust.value;
    const rain = envUniforms.uWeatherRain.value;
    const cloud = envUniforms.uWeatherCloud.value;
    const fogW = envUniforms.uWeatherFog.value;
    const sunDim = envUniforms.uSunDim.value;
    // 阴雨雾天体积光显著减弱（阵风扬尘/水汽反而略增强光束质感，但不超过晴天）
    const shaftWeather = clamp(1 - Math.min(0.92, sunDim * 1.1 + fogW * 0.45 + rain * 0.5 + cloud * 0.22), 0, 1);
    const windRough = clamp((windStrength - 0.72) * 0.5 + windGust * 0.22, 0, 0.3);

    // 光柱
    const su = shaftMat.uniforms;
    su.uTime.value = elapsed;
    su.uSunDir.value.copy(sunDir);
    su.uStrength.value = sky.shaftStrength * 0.8 * shaftWeather * (1 + windRough * 0.25);
    su.uColor.value.copy(sky.sunColor).lerp(colShaftWarm, 0.35);
    const shaftOn = su.uStrength.value > 0.025;
    if (shaftMesh.visible !== shaftOn) shaftMesh.visible = shaftOn;

    // 萤火虫：雨天明显减少，阴天略减
    const fu = (fireflies.material as THREE.ShaderMaterial).uniforms;
    fu.uTime.value = elapsed;
    fu.uIntensity.value = (0.15 + sky.firefly * 1.1) * (1 - rain * 0.78) * (1 - cloud * 0.16);
    fireflies.visible = true;

    // 花粉：雨天与强风时减少
    const pu = (pollen.material as THREE.ShaderMaterial).uniforms;
    pu.uTime.value = elapsed;
    pu.uIntensity.value = sky.pollen * 0.95 * (1 - rain * 0.72) * (1 - clamp((windStrength - 0.7) * 0.5 + windGust * 0.12, 0, 0.4));
    pu.uColor.value.copy(sky.sunColor).lerp(colPollenWarm, 0.6);

    // 蝴蝶：雨天 / 强风阵风时避风躲藏（缩放平滑到 0，不突然消失）
    const butterflyWeather = clamp(1 - rain * 1.15 - clamp((windStrength - 0.82) * 0.85, 0, 0.6) - windGust * 0.2, 0.08, 1);
    const butterflyShown = clamp(sky.butterfly * butterflyWeather, 0, 1);
    const butterflyScaleK = smoothstep(0.06, 0.52, butterflyShown);
    const bu = butterflyMat.uniforms;
    bu.uTime.value = elapsed;
    bu.uActivity.value = sky.butterfly * (0.45 + 0.55 * butterflyWeather);
    bu.uSunColor.value.copy(sky.sunColor);
    bu.uSkyColor.value.copy(sky.horizon).lerp(colWhite, 0.35);
    for (let i = 0; i < bData.length; i++) {
      const b = bData[i];
      const t = elapsed * b.speed + b.phase;
      const x = b.cx + Math.cos(t) * b.radius + Math.sin(t * 2.3) * 0.35;
      const z = b.cz + Math.sin(t * 0.83) * b.radius * 0.8 + Math.cos(t * 1.9) * 0.3;
      const gy = heightAt(x, z);
      const y = Math.max(gy + 0.35, b.cy + 0.95) + Math.sin(t * 2.7) * 0.42 + 0.35;
      const dx = -Math.sin(t) * b.radius + Math.cos(t * 2.3) * 0.8;
      const dz = Math.cos(t * 0.83) * b.radius * 0.66 - Math.sin(t * 1.9) * 0.57;
      const yaw = Math.atan2(dx, dz);
      leafDummy.position.set(x, y, z);
      leafDummy.rotation.set(Math.sin(t * 2.1) * 0.18, yaw, Math.sin(t * 3.3) * 0.22, 'YXZ');
      const baseScale = b.scale * (0.55 + 0.45 * clamp(sky.butterfly + 0.25, 0, 1));
      leafDummy.scale.setScalar(baseScale * butterflyScaleK);
      leafDummy.updateMatrix();
      butterflies.setMatrixAt(i, leafDummy.matrix);
    }
    butterflies.instanceMatrix.needsUpdate = true;

    // 鸟群：雨天 / 强风时逐渐隐去（缩放平滑过渡），高湿雾天由雾色自动淡化
    const birdWeather = clamp(1 - rain * 1.25 - clamp((windStrength - 1.0) * 0.7, 0, 0.4), 0, 1);
    const birdScaleK = smoothstep(0.08, 0.55, birdWeather);
    const bru = birdMat.uniforms;
    bru.uTime.value = elapsed;
    bru.uFogColor.value.copy(sky.fogColor);
    bru.uFogDensity.value = sky.fogDensity;
    bru.uSkyHorizon.value.copy(sky.horizon);
    for (let i = 0; i < birdCount; i++) {
      const bo = birdOffsets[i];
      const f = flocks[bo.flock];
      const ang = elapsed * f.speed * f.dir + f.phase;
      const orbit = (a: number, out: THREE.Vector3) => {
        out.set(f.cx + Math.cos(a) * f.radius, f.cy + Math.sin(a * 2.0 + f.phase) * 4.5, f.cz + Math.sin(a) * f.radius * 0.82);
      };
      orbit(ang, birdPos);
      orbit(ang + 0.02 * f.dir, birdPosAhead);
      const fwdX = birdPosAhead.x - birdPos.x;
      const fwdZ = birdPosAhead.z - birdPos.z;
      const fl = Math.hypot(fwdX, fwdZ) || 1;
      const fx = fwdX / fl;
      const fz = fwdZ / fl;
      // 侧向与后方偏移
      const sx = -fz;
      const sz = fx;
      const px = birdPos.x - fx * bo.back + sx * bo.side;
      const pz = birdPos.z - fz * bo.back + sz * bo.side;
      const py = birdPos.y + bo.up + Math.sin(elapsed * 0.8 + i * 1.3) * 0.5;
      const yaw = Math.atan2(fx, fz);
      birdDummy.position.set(px, py, pz);
      birdDummy.rotation.set(0, yaw, -f.dir * 0.12, 'YXZ');
      birdDummy.scale.setScalar(bo.scale * f.size * 1.35 * birdScaleK);
      birdDummy.updateMatrix();
      birds.setMatrixAt(i, birdDummy.matrix);
    }
    birds.instanceMatrix.needsUpdate = true;

    // 落叶：活跃比例随风力增大（微风约 40%，强风/阵风全部飘落），并叠加统一风场的水平漂移
    if (!leafInit) {
      leafInit = true;
      leafStates.forEach((lf) => respawnLeaf(lf, camera, true));
    }
    const leafActiveFrac = clamp(0.42 + (windStrength - 0.42) * 0.85 + windGust * 0.38 + windBase * 0.1 - rain * 0.28 - fogW * 0.12, 0.22, 1.0);
    const leafDriftSpeed = windStrength * 0.95 + windGust * 2.5 + windBase * 0.45;
    const leafDriftX = windDirX * leafDriftSpeed;
    const leafDriftZ = windDirZ * leafDriftSpeed;
    const leafFallMul = 1 + rain * 0.28;
    const leafFadeK = 1 - Math.exp(-dt * 3.2);
    for (let i = 0; i < leafCount; i++) {
      const lf = leafStates[i];
      const wantActive = lf.rank < leafActiveFrac ? 1 : 0;
      lf.fade += (wantActive - lf.fade) * leafFadeK;
      lf.phase += dt * (1 + windGust * 0.35);
      lf.pos.y -= lf.fallSpeed * leafFallMul * dt;
      // 自身飘摇 + 风向水平漂移 + 阵风中的横向湍流
      const turb = windGust * Math.sin(elapsed * 1.7 + i * 2.3) * 0.5;
      lf.pos.x += (Math.sin(lf.phase * lf.swayFreq + i) * lf.swayAmp + Math.sin(elapsed * 0.4 + i) * 0.08 + leafDriftX + -windDirZ * turb) * dt;
      lf.pos.z += (Math.cos(lf.phase * lf.swayFreq * 0.83 + i * 1.7) * lf.swayAmp * 0.6 + leafDriftZ + windDirX * turb) * dt;
      const gy = heightAt(lf.pos.x, lf.pos.z);
      const tooFar = Math.hypot(lf.pos.x - camera.position.x, lf.pos.z - camera.position.z) > 34;
      if (lf.pos.y < gy + 0.06 || tooFar) {
        respawnLeaf(lf, camera, false);
      }
      leafDummy.position.copy(lf.pos);
      // 一边下落一边翻转、飘摇；风大时翻转更明显
      const spinBoost = 1 + windGust * 0.8;
      leafDummy.rotation.set(
        lf.phase * lf.spinSpeed * 0.8 * spinBoost + i,
        lf.yaw + lf.phase * lf.spinSpeed * 0.3 * spinBoost,
        Math.sin(lf.phase * lf.swayFreq) * (0.9 + windGust * 0.35),
        'YXZ',
      );
      leafDummy.scale.setScalar(lf.scale * lf.fade);
      leafDummy.updateMatrix();
      leaves.setMatrixAt(i, leafDummy.matrix);
    }
    leaves.instanceMatrix.needsUpdate = true;

    void ancient;
    void tmpColors;
    void ANCIENT_TREE_POS;
    void POOL;
    void WATERFALL;
    void fbm;
    void cliffLineZ;
  };

  const particleTotal =
    (fireflies.geometry as THREE.InstancedBufferGeometry).instanceCount +
    (pollen.geometry as THREE.InstancedBufferGeometry).instanceCount +
    butterflies.count +
    birds.count +
    leaves.count;
  return { group, update, particles: particleTotal, shafts: sunShaftTargets.length };
}
