import * as THREE from 'three';
import { POOL, WATERFALL, river } from './config';
import { heightAt, streamCenterX, streamSurfaceY } from './heightfield';
import { EFFECT_LAYER, type RenderPipeline } from '../core/pipeline';
import type { SkyState } from './sky';
import { clamp, smoothstep } from '../core/noise';
import { createWaterNoiseTexture } from './waterTex';
import { envUniforms } from './envUniforms';
import { getWaterRocks } from './rocks';
import {
  POOL_RIM_SEG,
  auditWaterMesh,
  findShoreSpan,
  getPoolRimTexture,
  isInsidePoolWater,
  isPoolMouthAngle,
  poolRimRadiusAt,
  type WaterAuditIssue,
  type WaterBoundaryAudit,
} from './waterBounds';

export const GLSL_NOISE = /* glsl */ `
float wHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float wNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(wHash(i), wHash(i + vec2(1.0, 0.0)), u.x), mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float wFbm(vec2 p) {
  float s = 0.0;
  float a = 0.56;
  for (int i = 0; i < 4; i++) {
    s += a * wNoise(p);
    p = p * 2.03 + vec2(13.7, 7.1);
    a *= 0.5;
  }
  return s;
}
`;

/** 调试图层：只在 Water Debug Mode 打开时由管线在 effects 通道额外渲染 */
export const WATER_DEBUG_LAYER = 3;

const waterVertex = /* glsl */ `
attribute vec2 aAcross;
attribute vec2 aAlong;
attribute float aShore;
attribute float aDepth;
attribute float aFoam;
uniform float uTime;
uniform float uWaveSpeed;
uniform float uVertexWave;
varying vec3 vWorldPos;
varying vec2 vUv;
varying vec2 vAcrossDir;
varying vec2 vAlongDir;
varying float vShore;
varying float vDepth;
varying float vFoam;
void main() {
  vUv = uv;
  vAcrossDir = aAcross;
  vAlongDir = aAlong;
  vShore = aShore;
  vDepth = aDepth;
  vFoam = aFoam;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  // 岸边（裙边附近）衰减顶点波动，避免水面上下浮动时穿出岸坡
  float edgeCalm = smoothstep(0.05, 0.45, aShore);
  float w = sin(wp.x * 0.85 + uTime * 1.35 + wp.z * 0.55) * 0.016 + sin(wp.z * 1.25 - uTime * 1.85 + wp.x * 0.32) * 0.012;
  wp.y += w * uVertexWave * edgeCalm;
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const waterFragment = /* glsl */ `
uniform float uTime;
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform sampler2D tReflection;
uniform sampler2D tNoise;
uniform sampler2D tPoolRim;
uniform sampler2D tRockMap;
uniform vec2 uRockMin;
uniform float uRockInvSize;
uniform vec2 uPoolCenter;
uniform float uClipPool;
uniform mat4 uReflectionMatrix;
uniform float uUsePlanar;
uniform float uReflectionValid;
uniform float uPlaneY;
uniform vec2 uResolution;
uniform vec3 uCamPos;
uniform float uNear;
uniform float uFar;
uniform mat4 uViewMat;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uSkyZenith;
uniform vec3 uSkyHorizon;
uniform vec3 uSkyMid;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uShallowColor;
uniform vec3 uDeepColor;
uniform vec3 uFoamColor;
uniform float uAcrossScale;
uniform float uNoiseScale;
uniform float uNormalStrength;
uniform float uWaveSpeed;
uniform float uRefract;
uniform float uAbsorb;
uniform vec2 uFoamCenter;
uniform float uFoamRange;
uniform float uShoreFoam;
uniform float uReflectivity;
uniform float uSpecStrength;
uniform float uCaustic;
uniform float uFlowScale;
uniform float uRockAmt;
uniform float uWindAmt;
// ---- 统一环境状态（与 envUniforms 共享引用）----
uniform vec2 uWindDir;
uniform float uWindStrength;
uniform float uWindBase;
uniform float uWindGust;
uniform float uWindSway;
uniform float uWeatherRain;
uniform float uWeatherCloud;
uniform float uWeatherFog;
uniform float uWetness;
uniform vec4 uPlayerRipple0;
uniform vec4 uPlayerRipple1;
uniform vec4 uPlayerRipple2;
uniform float uFallsProximity;
varying vec3 vWorldPos;
varying vec2 vUv;
varying vec2 vAcrossDir;
varying vec2 vAlongDir;
varying float vShore;
varying float vDepth;
varying float vFoam;

float wHash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float linearizeDepth(float d) {
  float z = d * 2.0 - 1.0;
  return (2.0 * uNear * uFar) / (uFar + uNear - z * (uFar - uNear));
}

// 程序化雨滴涟漪：返回 xy = 法线斜率扰动，z = 白色水花强度
vec3 rainRing(vec2 xz, float tt, float scale, float seed) {
  vec2 p = xz * scale;
  vec2 id = floor(p);
  vec2 f = fract(p) - 0.5;
  float h1 = wHash21(id + seed);
  float h2 = wHash21(id * 1.37 + seed + 7.3);
  float life = fract(tt * (0.72 + h2 * 0.58) + h1 * 3.1);
  vec2 c = (vec2(wHash21(id + 13.1 + seed), wHash21(id + 27.7 + seed)) - 0.5) * 0.55;
  vec2 d = f - c;
  float r = length(d) + 1e-4;
  float rr = life * 0.46;
  float band = smoothstep(0.085, 0.0, abs(r - rr)) * (1.0 - life) * (1.0 - life);
  float wv = band * sin((r - rr) * 46.0);
  return vec3((d / r) * wv, band);
}

// 玩家涉水 / 入水产生的扩散涟漪环：只影响圆环附近局部片元
void addPlayerRipple(vec4 rp, vec2 xz, float tt, inout vec2 slope, inout float foam) {
  float age = tt - rp.z;
  if (age > 0.0 && age < 2.6 && rp.w > 0.001) {
    vec2 d = xz - rp.xy;
    float r = length(d) + 1e-4;
    float radius = 0.3 + age * 0.95;
    float width = 0.2 + age * 0.28;
    float band = smoothstep(width, 0.0, abs(r - radius));
    float decay = exp(-age * 1.4) * rp.w;
    float wv = band * sin((r - radius) * 13.0) * decay;
    slope += (d / r) * wv;
    foam += smoothstep(0.26, 0.0, abs(r - radius)) * decay * (0.2 * smoothstep(0.2, 0.0, age) + 0.05);
  }
}

vec3 sampleSky(vec3 R) {
  vec3 c = mix(uSkyHorizon, uSkyMid, smoothstep(0.0, 0.22, R.y));
  c = mix(c, uSkyZenith, smoothstep(0.18, 0.85, R.y));
  // 阴天 / 雨天：天空反射变灰变暗，太阳高光被云层遮挡
  float wDim = 1.0 - 0.24 * uWeatherCloud - 0.14 * uWeatherRain - 0.08 * uWeatherFog;
  c *= wDim;
  float l = dot(c, vec3(0.3, 0.55, 0.15));
  c = mix(c, vec3(l) * vec3(0.92, 0.96, 1.0), clamp(uWeatherCloud * 0.35 + uWeatherRain * 0.25, 0.0, 0.5));
  float s = max(dot(R, uSunDir), 0.0);
  float sunVis = 1.0 - 0.78 * uWeatherCloud - 0.5 * uWeatherRain;
  c += uSunColor * (pow(s, 220.0) * 2.2 + pow(s, 14.0) * 0.16) * max(sunVis, 0.05);
  return c;
}

void main() {
  // 河道网格与水潭网格以「潭缘查找表」为界互补拼接：河道只渲染水潭之外的片元
  if (uClipPool > 0.5) {
    vec2 dp = vWorldPos.xz - uPoolCenter;
    float ang = atan(dp.y, dp.x);
    float idx = (ang + 3.14159265) / 6.2831853 * 128.0;
    float rimR = texture2D(tPoolRim, vec2((idx + 0.5) / 129.0, 0.5)).r;
    if (dot(dp, dp) < (rimR - 0.04) * (rimR - 0.04)) discard;
  }

  vec2 screenUV = gl_FragCoord.xy / uResolution;
  float aspect = uResolution.x / uResolution.y;
  float eyeDist = length(uCamPos - vWorldPos);
  float t = uTime * uWaveSpeed;
  float isFlow = 1.0 - step(0.5, uUsePlanar);

  // ---- 多层次动态波纹：沿程弯道流速起伏 + 中心快 / 近岸慢的分层速度 ----
  vec2 q = vec2(vUv.x * uAcrossScale, vUv.y);
  vec2 nq = q * uNoiseScale;
  float bend = 0.84 + 0.26 * sin(vUv.y * 2.7 + 0.8) * sin(vUv.y * 1.13 + 2.0);
  float crossF = mix(0.62, 1.22, smoothstep(0.0, 0.78, vShore));
  float flowMul = mix(1.0, bend * crossF, isFlow);
  float flow = t * uFlowScale * flowMul;
  vec4 n1 = texture2D(tNoise, nq + vec2(0.0, -flow * 0.055));
  vec4 n2 = texture2D(tNoise, nq * 2.31 + vec2(0.37, -flow * 0.094));
  vec4 n3 = texture2D(tNoise, vec2(nq.x * 1.13 + nq.y * 0.43, nq.y * 0.9 - nq.x * 0.38) + vec2(0.63, -flow * 0.148));
  vec2 g = (n1.xy * 2.0 - 1.0) + (n2.xy * 2.0 - 1.0) * 0.62 + (n3.xy * 2.0 - 1.0) * 0.42;

  // 世界空间法线扰动：风纹、雨滴涟漪、玩家涟漪、岩石绕流
  vec2 worldSlope = vec2(0.0);

  // ---- 风：沿风向的细碎风纹（强风 / 阵风时水面起皱）----
  float wPh = dot(vWorldPos.xz, uWindDir) * 1.15 - uTime * (2.6 + uWindStrength * 2.2 + uWindGust * 2.6);
  float wPh2 = dot(vWorldPos.xz, vec2(-uWindDir.y, uWindDir.x)) * 1.9 + uTime * 1.7 + wPh * 0.7;
  float windK = (uWindBase * 0.55 + uWindGust * 1.05) * uWindSway * uWindAmt * mix(0.45, 1.0, isFlow);
  vec2 windSlope = uWindDir * (cos(wPh) * 0.02 + cos(wPh * 2.3 + 1.1) * 0.009) * windK
                 + vec2(-uWindDir.y, uWindDir.x) * cos(wPh2) * 0.01 * windK;
  worldSlope += windSlope;

  // ---- 雨滴涟漪 ----
  float rainFoam = 0.0;
  if (uWeatherRain > 0.02) {
    float rt = uTime * 2.1;
    vec3 ra = rainRing(vWorldPos.xz, rt, 1.55, 1.7);
    vec3 rb = rainRing(vWorldPos.xz, rt * 1.13 + 3.0, 2.35, 9.3);
    float rfade = mix(1.0, 1.0 - smoothstep(42.0, 85.0, eyeDist), 0.7);
    worldSlope += (ra.xy + rb.xy * 0.7) * (uWeatherRain * 0.3 * rfade);
    rainFoam = (ra.z + rb.z * 0.8) * rfade;
  }

  // ---- 玩家涟漪（最多 3 圈）----
  vec2 rippleSlope = vec2(0.0);
  float rippleFoam = 0.0;
  addPlayerRipple(uPlayerRipple0, vWorldPos.xz, uTime, rippleSlope, rippleFoam);
  addPlayerRipple(uPlayerRipple1, vWorldPos.xz, uTime, rippleSlope, rippleFoam);
  addPlayerRipple(uPlayerRipple2, vWorldPos.xz, uTime, rippleSlope, rippleFoam);
  worldSlope += rippleSlope * 0.82;
  rippleFoam *= 1.0;

  // ---- 岩石绕流：单次采样预烘焙的世界空间绕流图（R=扰动强度, GB=侧向排开方向, A=上下游偏置）----
  float rockFoam = 0.0;
  float rockWake = 0.0;
  {
    vec2 ruv = clamp((vWorldPos.xz - uRockMin) * uRockInvSize, 0.0, 1.0);
    vec4 rk = texture2D(tRockMap, ruv);
    float rm = rk.r * uRockAmt;
    if (rm > 0.02) {
      vec2 nudge = rk.gb * 2.0 - 1.0;
      float alongBias = rk.a * 2.0 - 1.0; // -1 上游（迎水面）… +1 下游（尾流）
      float up = max(-alongBias, 0.0);
      float down = max(alongBias, 0.0);
      float sidePh = dot(vWorldPos.xz, vAlongDir) * 3.8 - flow * 4.6;
      worldSlope += nudge * rm * (0.2 + 0.08 * sin(sidePh)) + vAlongDir * (up * rm * sin(sidePh + 1.4) * 0.16);
      float ringFoam = smoothstep(0.52, 0.94, rm);
      rockWake = down * rm;
      rockFoam = ringFoam * 0.52 + rockWake * (0.35 + 0.3 * sin(dot(vWorldPos.xz, vAcrossDir) * 5.0 + flow * 6.0));
    }
  }

  float calm = mix(0.3, 1.0, smoothstep(0.0, 0.35, vShore));
  float nStr = uNormalStrength * calm * (1.0 + uWindGust * 0.3 * uWindAmt);
  vec3 N = normalize(vec3(0.0, 1.0, 0.0)
    + vec3(vAcrossDir.x, 0.0, vAcrossDir.y) * (g.x * nStr)
    + vec3(vAlongDir.x, 0.0, vAlongDir.y) * (g.y * nStr)
    + vec3(worldSlope.x, 0.0, worldSlope.y));
  vec3 V = normalize(uCamPos - vWorldPos);
  float NdotV = max(dot(N, V), 0.0);
  float fresnel = 0.045 + 0.955 * pow(1.0 - NdotV, 4.2);

  float surfViewZ = -(uViewMat * vec4(vWorldPos, 1.0)).z;
  float centerDepth = linearizeDepth(texture2D(tDepth, screenUV).r);
  float waterDepth = max(centerDepth - surfViewZ, 0.0);

  // ---- 折射 + 水体吸收（远处退化为无折射采样，降低带宽）----
  vec3 refrCol;
  if (eyeDist < 58.0) {
    vec2 refrUV = screenUV + N.xz * uRefract * 0.036 * (1.0 - fresnel) * clamp(9.0 / max(eyeDist, 2.5), 0.35, 1.25) * vec2(1.0 / aspect, 1.0);
    refrUV = clamp(refrUV, vec2(0.001), vec2(0.999));
    float refrDepth = linearizeDepth(texture2D(tDepth, refrUV).r);
    refrCol = texture2D(tScene, refrUV).rgb;
    if (refrDepth < surfViewZ - 0.02) {
      refrCol = texture2D(tScene, screenUV).rgb;
    }
  } else {
    refrCol = texture2D(tScene, screenUV).rgb;
  }
  float pathLen = waterDepth / max(NdotV * 0.82 + 0.18, 0.24);
  vec3 trans = exp(-pathLen * uAbsorb * vec3(1.0, 0.44, 0.26));
  vec3 body = mix(uShallowColor, uDeepColor, smoothstep(0.0, 3.2, waterDepth + (1.0 - vShore) * 0.3));
  body *= 0.72 + 0.28 * max(dot(N, uSunDir), 0.0) + 0.1 * uSunColor.r;
  // 浅水更通透（折射水底更清晰），深水更沉稳；阴雨天水下略暗
  float shallowK = 1.0 - smoothstep(0.0, 1.1, waterDepth);
  vec3 under = refrCol * trans + body * (1.0 - trans);
  under *= 1.0 + 0.1 * shallowK * (1.0 - 0.4 * uWeatherCloud - 0.25 * uWeatherRain);

  // 河床焦散：只在近处很浅的水域淡淡叠加（避免浅滩底部出现过亮的蜂窝状花纹）
  if (eyeDist < 42.0 && waterDepth < 1.8) {
    float c1 = texture2D(tNoise, nq * 1.7 + vec2(t * 0.017, -t * 0.026)).a;
    float c2 = texture2D(tNoise, nq * 2.6 + vec2(-t * 0.014, -t * 0.021) + 0.37).a;
    float caust = clamp(1.0 - abs(c1 - c2) * 2.2, 0.0, 1.0);
    caust *= caust;
    float sunK = 1.0 - 0.55 * uWeatherCloud - 0.35 * uWeatherRain;
    under += under * caust * 0.38 * trans * (1.0 - smoothstep(0.4, 1.5, waterDepth)) * uCaustic * max(sunK, 0.15);
  }

  // ---- 反射（平面反射：水潭 / 玩家附近的河面镜面）----
  vec3 R = reflect(-V, N);
  R.y = abs(R.y) + 0.015;
  R = normalize(R);
  vec3 refl = sampleSky(R);
  if (uUsePlanar > 0.5 && uReflectionValid > 0.5) {
    vec4 rc = uReflectionMatrix * vec4(vWorldPos.x + N.x * 0.35, uPlaneY, vWorldPos.z + N.z * 0.35, 1.0);
    vec2 ruv = rc.xy / max(rc.w, 1e-4) + N.xz * 0.032;
    if (ruv.x > 0.002 && ruv.x < 0.998 && ruv.y > 0.01 && ruv.y < 0.998) {
      vec3 sceneRefl = texture2D(tReflection, ruv).rgb;
      refl = mix(refl, sceneRefl * (1.0 - 0.12 * uWeatherRain), 0.95);
    }
  }
  vec3 col = mix(under, refl, clamp(fresnel * uReflectivity * 1.28, 0.0, 0.96));

  // 太阳高光（云层 / 雨幕削弱高光）
  vec3 H = normalize(V + uSunDir);
  float ndh = max(dot(N, H), 0.0);
  float spec = pow(ndh, 420.0) * 1.45 + pow(ndh, 84.0) * 0.07;
  float specVis = 1.0 - 0.65 * uWeatherCloud - 0.32 * uWeatherRain - 0.2 * uWeatherFog;
  col += uSunColor * spec * uSpecStrength * (0.35 + 0.65 * fresnel) * max(specVis, 0.08);

  // ---- 泡沫：岸线细沫 + 浅滩急流（顶点属性）+ 瀑布落点拍打 + 岩石绕流 + 雨滴 / 玩家涟漪 ----
  float coverage = vFoam;
  if (uShoreFoam > 0.01) {
    coverage += smoothstep(0.3, 0.05, vShore + (n2.z - 0.5) * 0.16 + (n3.z - 0.5) * 0.08) * uShoreFoam;
  }
  if (uFoamRange > 0.5) {
    float fd = length(vWorldPos.xz - uFoamCenter);
    float ang2 = atan(vWorldPos.z - uFoamCenter.y, vWorldPos.x - uFoamCenter.x);
    float lobe = 1.0 + 0.28 * sin(ang2 * 5.0 + uTime * 0.7) + 0.16 * sin(ang2 * 9.0 - uTime * 1.1);
    float rr = fd / (uFoamRange * lobe);
    float baseF = pow(clamp(1.0 - rr, 0.0, 1.0), 1.35);
    // 落点拍打：随时间向外扩散的泡沫脉冲环；雨天 / 靠近瀑布时更活跃
    float pulse = 0.5 + 0.5 * sin(fd * 1.25 - uTime * 3.6 + ang2 * 2.0);
    coverage += baseF * (0.95 + 0.35 * pulse) * (1.0 + 0.28 * uWeatherRain + 0.16 * uFallsProximity);
  }
  coverage += rockFoam;
  coverage += rippleFoam;
  if (uWeatherRain > 0.02) coverage += rainFoam * uWeatherRain * 0.42;
  coverage = clamp(coverage, 0.0, 1.2);
  if (coverage > 0.02) {
    float fn2 = texture2D(tNoise, nq * 2.91 + vec2(0.21, -flow * 0.17 * mix(1.0, 1.7, rockWake))).z;
    float pattern = n1.z * 0.42 + fn2 * 0.58;
    // 尾流里泡沫顺流拉长成条纹
    pattern += rockWake * 0.14 * sin(dot(vWorldPos.xz, vAcrossDir) * 6.5 + flow * 5.5);
    float lo = 0.6 - coverage * 0.22;
    float hi = 0.8 - coverage * 0.18;
    float foam = smoothstep(lo, hi, pattern) * smoothstep(0.02, 0.2, coverage);
    vec3 foamLit = uFoamColor * (0.62 + 0.3 * max(dot(N, uSunDir), 0.0) + 0.12 * max(uSunDir.y, 0.0));
    foamLit *= 1.0 - 0.22 * uWeatherCloud - 0.1 * uWeatherRain;
    col = mix(col, foamLit, clamp(foam * 0.9, 0.0, 0.9));
  }

  // 雾
  float fogF = 1.0 - exp(-uFogDensity * uFogDensity * eyeDist * eyeDist);
  col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));

  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

interface WaterParams {
  usePlanar: number;
  clipPool: number;
  shallow: [number, number, number];
  deep: [number, number, number];
  acrossScale: number;
  noiseScale: number;
  normalStrength: number;
  waveSpeed: number;
  refract: number;
  absorb: number;
  foamCenter: [number, number];
  foamRange: number;
  shoreFoam: number;
  reflectivity: number;
  specStrength: number;
  caustic: number;
  vertexWave: number;
  /** 沿程流动速度倍率（水潭静水很小） */
  flowScale: number;
  /** 岩石绕流强度（水潭较弱） */
  rockAmt: number;
  /** 风纹强度 */
  windAmt: number;
}

function createWaterMaterial(params: WaterParams, noiseTex: THREE.DataTexture, rimTex: THREE.DataTexture, rockTex: THREE.DataTexture): THREE.ShaderMaterial {
  const uniforms = {
    // 共享环境时间与风 / 天气 / 玩家交互 uniform（由 EnvironmentController 统一更新）
    uTime: envUniforms.uTime,
    uWindDir: envUniforms.uWindDir,
    uWindStrength: envUniforms.uWindStrength,
    uWindBase: envUniforms.uWindBase,
    uWindGust: envUniforms.uWindGust,
    uWindSway: envUniforms.uWindSway,
    uWeatherRain: envUniforms.uWeatherRain,
    uWeatherCloud: envUniforms.uWeatherCloud,
    uWeatherFog: envUniforms.uWeatherFog,
    uWetness: envUniforms.uWetness,
    uPlayerRipple0: envUniforms.uPlayerRipple0,
    uPlayerRipple1: envUniforms.uPlayerRipple1,
    uPlayerRipple2: envUniforms.uPlayerRipple2,
    uFallsProximity: envUniforms.uFallsProximity,
    tRockMap: { value: rockTex },
    uRockMin: { value: new THREE.Vector2(-256, -256) },
    uRockInvSize: { value: 1 / 512 },
    uFlowScale: { value: params.flowScale },
    uRockAmt: { value: params.rockAmt },
    uWindAmt: { value: params.windAmt },
    uWaveSpeed: { value: params.waveSpeed },
    uVertexWave: { value: params.vertexWave },
    tScene: { value: null as THREE.Texture | null },
    tDepth: { value: null as THREE.Texture | null },
    tReflection: { value: null as THREE.Texture | null },
    tNoise: { value: noiseTex },
    tPoolRim: { value: rimTex },
    uPoolCenter: { value: new THREE.Vector2(POOL.x, POOL.z) },
    uClipPool: { value: params.clipPool },
    uReflectionMatrix: { value: new THREE.Matrix4() },
    uUsePlanar: { value: params.usePlanar },
    uReflectionValid: { value: 1 },
    uPlaneY: { value: POOL.waterY },
    uResolution: { value: new THREE.Vector2(1, 1) },
    uCamPos: { value: new THREE.Vector3() },
    uNear: { value: 0.1 },
    uFar: { value: 900 },
    uViewMat: { value: new THREE.Matrix4() },
    uSunDir: { value: new THREE.Vector3(0.4, 0.3, -0.8) },
    uSunColor: { value: new THREE.Color(1, 0.9, 0.7) },
    uSkyZenith: { value: new THREE.Color(0.1, 0.2, 0.4) },
    uSkyHorizon: { value: new THREE.Color(0.8, 0.7, 0.6) },
    uSkyMid: { value: new THREE.Color(0.4, 0.6, 0.8) },
    uFogColor: { value: new THREE.Color(0.7, 0.7, 0.65) },
    uFogDensity: { value: 0.004 },
    uShallowColor: { value: new THREE.Color(...params.shallow) },
    uDeepColor: { value: new THREE.Color(...params.deep) },
    uFoamColor: { value: new THREE.Color(0.68, 0.78, 0.83) },
    uAcrossScale: { value: params.acrossScale },
    uNoiseScale: { value: params.noiseScale },
    uNormalStrength: { value: params.normalStrength },
    uRefract: { value: params.refract },
    uAbsorb: { value: params.absorb },
    uFoamCenter: { value: new THREE.Vector2(...params.foamCenter) },
    uFoamRange: { value: params.foamRange },
    uShoreFoam: { value: params.shoreFoam },
    uReflectivity: { value: params.reflectivity },
    uSpecStrength: { value: params.specStrength },
    uCaustic: { value: params.caustic },
  };
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: waterVertex,
    fragmentShader: waterFragment,
    transparent: true,
    blending: THREE.NoBlending,
    depthWrite: false,
    depthTest: true,
    side: THREE.FrontSide,
    fog: false,
  });
}

// ---------------------------------------------------------------------------
// 几何体：边界由 Water Boundary System 根据地形-水面交线生成
// ---------------------------------------------------------------------------

interface BuiltWater {
  geometry: THREE.BufferGeometry;
  boundary: number[][];
}

function buildRiverGeometry(): BuiltWater {
  const ROWS = 264;
  const A = [-1, -0.86, -0.68, -0.42, -0.14, 0.14, 0.42, 0.68, 0.86, 1];
  const K = 0.86;
  const TUCK = 0.4;
  const SKIRT_DROP = 0.07;
  const COLS = A.length;
  const pos: number[] = [];
  const uv: number[] = [];
  const across: number[] = [];
  const along: number[] = [];
  const shore: number[] = [];
  const depth: number[] = [];
  const foam: number[] = [];
  const idx: number[] = [];
  const leftLine: number[] = [];
  const rightLine: number[] = [];
  let rows = 0;
  for (let r = 0; r < ROWS; r++) {
    const t = r / (ROWS - 1);
    const s = river.sample(t);
    const perpX = s.tz;
    const perpZ = -s.tx;
    const maxSide = s.w * 1.05 + 0.06 + 3.6;
    const span = findShoreSpan(s.x, s.z, perpX, perpZ, s.y, maxSide, 0.18);
    if (!span.valid) continue;
    const wPos = Math.max(span.pos - TUCK, 0.12);
    const wNeg = Math.max(span.neg - TUCK, 0.12);
    const arc = t * river.totalLength;
    const v = arc * 0.32;
    for (let c = 0; c < COLS; c++) {
      const a = A[c];
      let off: number;
      let y = s.y;
      let sh: number;
      const isSkirt = a <= -1 || a >= 1;
      if (a <= -1) {
        off = -span.neg;
        sh = 0;
      } else if (a >= 1) {
        off = span.pos;
        sh = 0;
      } else if (a < 0) {
        off = (a / K) * wNeg;
        sh = clamp((span.neg + off) / 1.4, 0, 1);
      } else {
        off = (a / K) * wPos;
        sh = clamp((span.pos - off) / 1.4, 0, 1);
      }
      const x = s.x + perpX * off;
      const z = s.z + perpZ * off;
      const h = heightAt(x, z);
      if (isSkirt) {
        y = s.y - SKIRT_DROP;
        if (h < y) y = Math.max(h + 0.03, s.y - 4.5);
      }
      const dM = Math.max(s.y - h, 0);
      pos.push(x, y, z);
      uv.push(0.5 + 0.5 * a, v);
      across.push(perpX, perpZ);
      along.push(s.tx, s.tz);
      shore.push(sh);
      depth.push(clamp(dM / 2.4, 0, 1));
      // 浅滩 / 急流白沫：水浅且沿程有起伏的位置
      const rapid = 0.5 + 0.5 * Math.sin(arc * 0.13 + 1.7) * Math.sin(arc * 0.053);
      const f = sh > 0.05 ? clamp(1 - dM / 0.85, 0, 1) * (0.08 + 0.14 * rapid) : 0;
      foam.push(f);
    }
    if (rows % 1 === 0) {
      // 记录两侧边界点（取裙边外缘）
      const li = pos.length - COLS * 3;
      leftLine.push(pos[li], pos[li + 1] + SKIRT_DROP, pos[li + 2]);
      const ri = pos.length - 3;
      rightLine.push(pos[ri], pos[ri + 1] + SKIRT_DROP, pos[ri + 2]);
    }
    rows++;
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < COLS - 1; c++) {
      const a = r * COLS + c;
      const b = a + 1;
      const d = a + COLS;
      const e = d + 1;
      idx.push(a, d, b, b, d, e);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aAcross', new THREE.Float32BufferAttribute(across, 2));
  geo.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 2));
  geo.setAttribute('aShore', new THREE.Float32BufferAttribute(shore, 1));
  geo.setAttribute('aDepth', new THREE.Float32BufferAttribute(depth, 1));
  geo.setAttribute('aFoam', new THREE.Float32BufferAttribute(foam, 1));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return { geometry: geo, boundary: [leftLine, rightLine] };
}

function buildPoolGeometry(): BuiltWater {
  // 前 6 圈为水面（最后一圈略向内收，保证可见水线完整），第 7 圈为沉入地形的裙边
  const RING_FR = [0.0, 0.2, 0.42, 0.63, 0.82, 1.0];
  const INSET = 0.42;
  const SKIRT_DROP = 0.07;
  const SEG = 96;
  const pos: number[] = [];
  const uv: number[] = [];
  const across: number[] = [];
  const along: number[] = [];
  const shore: number[] = [];
  const depth: number[] = [];
  const foam: number[] = [];
  const idx: number[] = [];
  const loop: number[] = [];
  const ringCount = RING_FR.length + 1;
  for (let ri = 0; ri < ringCount; ri++) {
    const isSkirt = ri === RING_FR.length;
    for (let s = 0; s <= SEG; s++) {
      const a = (s / SEG) * Math.PI * 2;
      const rim = poolRimRadiusAt(a);
      const r = isSkirt ? rim : RING_FR[ri] * (rim - INSET);
      const x = POOL.x + Math.cos(a) * r;
      const z = POOL.z + Math.sin(a) * r;
      const h = heightAt(x, z);
      const y = isSkirt ? POOL.waterY - SKIRT_DROP : POOL.waterY;
      pos.push(x, y, z);
      uv.push((x - POOL.x) * 0.2, (z - POOL.z) * 0.2);
      across.push(1, 0);
      along.push(0, 1);
      shore.push(isSkirt ? 0 : clamp((rim - r) / 1.5, 0, 1));
      depth.push(clamp((POOL.waterY - h) / 2.8, 0, 1));
      foam.push(0);
      if (isSkirt && s < SEG) loop.push(x, POOL.waterY, z);
    }
  }
  const stride = SEG + 1;
  for (let ri = 0; ri < ringCount - 1; ri++) {
    for (let s = 0; s < SEG; s++) {
      const a = ri * stride + s;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aAcross', new THREE.Float32BufferAttribute(across, 2));
  geo.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 2));
  geo.setAttribute('aShore', new THREE.Float32BufferAttribute(shore, 1));
  geo.setAttribute('aDepth', new THREE.Float32BufferAttribute(depth, 1));
  geo.setAttribute('aFoam', new THREE.Float32BufferAttribute(foam, 1));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return { geometry: geo, boundary: [loop] };
}

function buildStreamGeometry(): BuiltWater {
  const A = [-1, -0.86, -0.68, -0.42, -0.14, 0.14, 0.42, 0.68, 0.86, 1];
  const K = 0.86;
  const TUCK = 0.4;
  const SKIRT_DROP = 0.07;
  const COLS = A.length;
  const zStart = -250;
  const zEnd = -147.5;
  const STEP = 0.85;
  const pos: number[] = [];
  const uv: number[] = [];
  const across: number[] = [];
  const along: number[] = [];
  const shore: number[] = [];
  const depth: number[] = [];
  const foam: number[] = [];
  const idx: number[] = [];
  const leftLine: number[] = [];
  const rightLine: number[] = [];
  let rows = 0;
  for (let z = zStart; z <= zEnd + 1e-4; z += STEP) {
    const cx = streamCenterX(z);
    const dxdz = streamCenterX(z + 0.4) - streamCenterX(z - 0.4);
    const tx = dxdz / 0.8;
    const tz = 1;
    const tl = Math.hypot(tx, tz);
    const nx = tx / tl;
    const nz = tz / tl;
    // 横截面固定沿 x 轴采样（与 carvePlateauStream 的 |x - streamCenterX(z)| 沟槽定义一致），
    // 并用 cliffClip 约束水边不越过崖口线
    const perpX = 1;
    const perpZ = 0;
    const halfW = 3.7 + 0.7 * Math.sin(z * 0.09 + 0.6);
    const surf = streamSurfaceY(z);
    const span = findShoreSpan(cx, z, perpX, perpZ, surf, halfW + 4.4, 0.18, true);
    if (!span.valid) continue;
    const wPos = Math.max(span.pos - TUCK, 0.12);
    const wNeg = Math.max(span.neg - TUCK, 0.12);
    for (let c = 0; c < COLS; c++) {
      const a = A[c];
      let off: number;
      let y = surf;
      let sh: number;
      const isSkirt = a <= -1 || a >= 1;
      if (a <= -1) {
        off = -span.neg;
        sh = 0;
      } else if (a >= 1) {
        off = span.pos;
        sh = 0;
      } else if (a < 0) {
        off = (a / K) * wNeg;
        sh = clamp((span.neg + off) / 1.4, 0, 1);
      } else {
        off = (a / K) * wPos;
        sh = clamp((span.pos - off) / 1.4, 0, 1);
      }
      const x = cx + perpX * off;
      const zz = z + perpZ * off;
      const h = heightAt(x, zz);
      if (isSkirt) {
        // 裙边常规下沉 7cm 埋入岸坡；若边界处地形低于水面（如崖口溢流缺口的落差），则裙边顺势垂落到地形
        y = surf - SKIRT_DROP;
        if (h < y) y = Math.max(h + 0.03, surf - 4.5);
      }
      const dM = Math.max(surf - h, 0);
      pos.push(x, y, zz);
      uv.push(0.5 + 0.5 * a, (z - zStart) * 0.32);
      across.push(perpX, perpZ);
      along.push(nx, nz);
      shore.push(sh);
      depth.push(clamp(dM / 1.8, 0, 1));
      const rapid = 0.5 + 0.5 * Math.sin(z * 0.31 + 1.2);
      const lipFoam = smoothstep(-170, -152.5, z) * 0.3;
      const f = sh > 0.05 ? (lipFoam * 0.6 + clamp(1 - dM / 0.7, 0, 1) * (0.1 + 0.2 * rapid)) : 0;
      foam.push(f);
    }
    const li = pos.length - COLS * 3;
    leftLine.push(pos[li], pos[li + 1] + SKIRT_DROP, pos[li + 2]);
    const ri = pos.length - 3;
    rightLine.push(pos[ri], pos[ri + 1] + SKIRT_DROP, pos[ri + 2]);
    rows++;
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < COLS - 1; c++) {
      const a = r * COLS + c;
      const b = a + 1;
      const d = a + COLS;
      const e = d + 1;
      idx.push(a, d, b, b, d, e);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('aAcross', new THREE.Float32BufferAttribute(across, 2));
  geo.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 2));
  geo.setAttribute('aShore', new THREE.Float32BufferAttribute(shore, 1));
  geo.setAttribute('aDepth', new THREE.Float32BufferAttribute(depth, 1));
  geo.setAttribute('aFoam', new THREE.Float32BufferAttribute(foam, 1));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return { geometry: geo, boundary: [leftLine, rightLine] };
}

// ---------------------------------------------------------------------------
// 岩石绕流图（世界空间 512² DataTexture）
//   R = 扰动强度；G,B = 侧向排开方向（-1..1）；A = 上下游偏置（0.5 中性，<0.5 迎水面，>0.5 尾流）
// 由水中岩石（河道浅滩巨石 / 水潭落点岩石）在构建时一次性烘焙，着色器只需一次采样。
// ---------------------------------------------------------------------------
const ROCK_MAP_RES = 512;
const ROCK_MAP_MIN = -256;

function buildRockFlowTexture(): THREE.DataTexture {
  const RES = ROCK_MAP_RES;
  const SIZE = RES * RES;
  const wSum = new Float32Array(SIZE);
  const nxSum = new Float32Array(SIZE);
  const nzSum = new Float32Array(SIZE);
  const aSum = new Float32Array(SIZE);
  const rocks = getWaterRocks();
  console.info(`[Water] 岩石绕流图烘焙：${rocks.length} 块水中/水边岩石`);
  for (const rock of rocks) {
    // 岩石处的水流方向：河道内用最近中心线切向；水潭 / 落点用自落点向外的径向
    let alx: number;
    let alz: number;
    if (rock.kind === 'river') {
      const t = river.nearestT(rock.x, rock.z);
      const sm = river.sample(t);
      alx = sm.tx;
      alz = sm.tz;
    } else {
      const dx = rock.x - WATERFALL.x;
      const dz = rock.z - (WATERFALL.baseZ + 1.2);
      const dl = Math.hypot(dx, dz) || 1;
      alx = dx / dl;
      alz = dz / dl;
    }
    const radius = Math.max(1.5, rock.r * 2.8);
    const strength = rock.kind === 'falls' ? 1.0 : rock.kind === 'river' ? 0.92 : 0.68;
    const gx0 = Math.max(0, Math.floor((rock.x - radius - ROCK_MAP_MIN) / (512 / RES)));
    const gx1 = Math.min(RES - 1, Math.ceil((rock.x + radius - ROCK_MAP_MIN) / (512 / RES)));
    const gz0 = Math.max(0, Math.floor((rock.z - radius - ROCK_MAP_MIN) / (512 / RES)));
    const gz1 = Math.min(RES - 1, Math.ceil((rock.z + radius - ROCK_MAP_MIN) / (512 / RES)));
    for (let gz = gz0; gz <= gz1; gz++) {
      const wz = ROCK_MAP_MIN + ((gz + 0.5) / RES) * 512;
      for (let gx = gx0; gx <= gx1; gx++) {
        const wx = ROCK_MAP_MIN + ((gx + 0.5) / RES) * 512;
        const dx = wx - rock.x;
        const dz = wz - rock.z;
        const d = Math.hypot(dx, dz);
        if (d > radius) continue;
        const k = 1 - d / radius;
        const w = Math.min(1, k * k * (1.2 + 0.8 * k)) * strength;
        // 侧向排开方向：垂直于流向、自岩石中心轴向外
        const along = dx * alx + dz * alz;
        let px = dx - alx * along;
        let pz = dz - alz * along;
        const pl = Math.hypot(px, pz);
        if (pl > 0.06) {
          px /= pl;
          pz /= pl;
        } else {
          // 正对轴线处：按横向随机破缺，避免完全对称
          const side = Math.sin(rock.x * 12.9898 + rock.z * 78.233) > 0 ? 1 : -1;
          px = -alz * side;
          pz = alx * side;
        }
        // 上下游偏置：u<0 为迎水面（水流先撞到岩石的一侧）
        const u = d > 0.02 ? along / d : 0;
        const idx = gz * RES + gx;
        wSum[idx] += w;
        nxSum[idx] += px * w;
        nzSum[idx] += pz * w;
        aSum[idx] += u * w;
      }
    }
  }
  const data = new Uint8Array(SIZE * 4);
  for (let i = 0; i < SIZE; i++) {
    const w = wSum[i];
    const o = i * 4;
    if (w > 0.002) {
      data[o] = Math.round(clamp(w, 0, 1) * 255);
      data[o + 1] = Math.round(clamp(0.5 + 0.5 * (nxSum[i] / w), 0, 1) * 255);
      data[o + 2] = Math.round(clamp(0.5 + 0.5 * (nzSum[i] / w), 0, 1) * 255);
      data[o + 3] = Math.round(clamp(0.5 + 0.5 * (aSum[i] / w), 0, 1) * 255);
    } else {
      data[o] = 0;
      data[o + 1] = 128;
      data[o + 2] = 128;
      data[o + 3] = 128;
    }
  }
  const tex = new THREE.DataTexture(data, RES, RES, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'water-rock-flow-map';
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// 调试可视化（Water Debug Mode，默认关闭）
// ---------------------------------------------------------------------------

function makeLineMat(color: number, opacity = 0.9, depthTest = false): THREE.LineBasicMaterial {
  return new THREE.LineBasicMaterial({ color, transparent: opacity < 1, opacity, depthTest, depthWrite: false });
}

function polyLine(points: number[], color: number, opacity = 0.9, depthTest = false, dy = 0): THREE.Line {
  // 可选整体抬升 dy，让贴着水面的边界线在地形遮挡测试下仍然清晰可见
  const pts = dy === 0 ? points : points.map((v, i) => (i % 3 === 1 ? v + dy : v));
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
  return new THREE.Line(g, makeLineMat(color, opacity, depthTest));
}

export interface WaterDebugResult {
  audit: WaterBoundaryAudit;
}

// ---------------------------------------------------------------------------
// 对外句柄
// ---------------------------------------------------------------------------

export interface WaterHandle {
  group: THREE.Group;
  riverMesh: THREE.Mesh;
  poolMesh: THREE.Mesh;
  streamMesh: THREE.Mesh;
  noiseTex: THREE.DataTexture;
  triangleCount: number;
  /** 烘焙进绕流图的水中岩石数量 */
  waterRockCount: number;
  /** 运行审计：水体顶点是否越界 / 岸边裙边是否悬空，返回问题列表 */
  audit(): WaterBoundaryAudit;
  /** 最近一次审计结果（启动时自动执行） */
  lastAudit: WaterBoundaryAudit;
  /** Water Debug Mode 开关 */
  setDebug(on: boolean): void;
  debugEnabled(): boolean;
  buildDebugInfo(): void;
  update(
    sky: SkyState,
    pipeline: RenderPipeline,
    camera: THREE.PerspectiveCamera,
    elapsed: number,
    reflectionPlaneY?: number,
    poolPlanarValid?: boolean,
  ): void;
}

export function createWater(scene: THREE.Scene): WaterHandle {
  const group = new THREE.Group();
  group.name = 'water';
  scene.add(group);

  const noiseTex = createWaterNoiseTexture();
  const rimTex = getPoolRimTexture();
  // 岩石绕流图（读取 rocks 模块收集的水中岩石）
  const rockTex = buildRockFlowTexture();
  const rockCount = getWaterRocks().length;

  const riverMat = createWaterMaterial({
    usePlanar: 0,
    clipPool: 1,
    shallow: [0.062, 0.2, 0.165],
    deep: [0.012, 0.062, 0.088],
    acrossScale: 2.6,
    noiseScale: 0.46,
    normalStrength: 0.3,
    waveSpeed: 0.95,
    refract: 1.05,
    absorb: 0.43,
    foamCenter: [0, 0],
    foamRange: 0,
    shoreFoam: 0.16,
    reflectivity: 1.0,
    specStrength: 1.0,
    caustic: 1.0,
    vertexWave: 0.4,
    flowScale: 1.0,
    rockAmt: 1.0,
    windAmt: 1.0,
  }, noiseTex, rimTex, rockTex);
  const poolMat = createWaterMaterial({
    usePlanar: 1,
    clipPool: 0,
    shallow: [0.04, 0.16, 0.17],
    deep: [0.008, 0.05, 0.076],
    acrossScale: 1.0,
    noiseScale: 0.95,
    normalStrength: 0.27,
    waveSpeed: 0.62,
    refract: 0.9,
    absorb: 0.53,
    foamCenter: [WATERFALL.x, WATERFALL.baseZ + 0.9],
    foamRange: 14.5,
    shoreFoam: 0.16,
    reflectivity: 1.0,
    specStrength: 1.05,
    caustic: 0.85,
    vertexWave: 0.8,
    flowScale: 0.22,
    rockAmt: 0.62,
    windAmt: 0.85,
  }, noiseTex, rimTex, rockTex);
  const streamMat = createWaterMaterial({
    usePlanar: 0,
    clipPool: 0,
    shallow: [0.062, 0.2, 0.17],
    deep: [0.014, 0.068, 0.09],
    acrossScale: 2.1,
    noiseScale: 0.5,
    normalStrength: 0.32,
    waveSpeed: 1.25,
    refract: 1.05,
    absorb: 0.4,
    foamCenter: [0, 0],
    foamRange: 0,
    shoreFoam: 0.2,
    reflectivity: 0.95,
    specStrength: 1.0,
    caustic: 0.9,
    vertexWave: 0.45,
    flowScale: 1.3,
    rockAmt: 0.5,
    windAmt: 0.85,
  }, noiseTex, rimTex, rockTex);

  const riverBuilt = buildRiverGeometry();
  const poolBuilt = buildPoolGeometry();
  const streamBuilt = buildStreamGeometry();
  const triangleCount =
    riverBuilt.geometry.getIndex()!.count / 3 + poolBuilt.geometry.getIndex()!.count / 3 + streamBuilt.geometry.getIndex()!.count / 3;

  const riverMesh = new THREE.Mesh(riverBuilt.geometry, riverMat);
  riverMesh.name = 'river-water';
  riverMesh.layers.set(EFFECT_LAYER);
  riverMesh.renderOrder = 10;
  riverMesh.frustumCulled = true;
  group.add(riverMesh);

  const poolMesh = new THREE.Mesh(poolBuilt.geometry, poolMat);
  poolMesh.name = 'pool-water';
  poolMesh.layers.set(EFFECT_LAYER);
  // 水潭先绘制，河道后绘制：出口处河道水面（略低于潭面）覆盖潭面伸入河道的裙边
  poolMesh.renderOrder = 9;
  poolMesh.frustumCulled = true;
  group.add(poolMesh);

  const streamMesh = new THREE.Mesh(streamBuilt.geometry, streamMat);
  streamMesh.name = 'plateau-stream';
  streamMesh.layers.set(EFFECT_LAYER);
  streamMesh.renderOrder = 10;
  group.add(streamMesh);

  const mats = [riverMat, poolMat, streamMat];

  // ---- 运行审计（自动检测穿模 / 悬空）----
  const runAudit = (): WaterBoundaryAudit => {
    const issues: WaterAuditIssue[] = [];
    const bodies: WaterBoundaryAudit['bodies'] = {};
    auditWaterMesh('pool', poolBuilt.geometry, issues, bodies, { poolMouth: true });
    auditWaterMesh('river', riverBuilt.geometry, issues, bodies, { clipPool: true });
    auditWaterMesh('stream', streamBuilt.geometry, issues, bodies);
    const total = issues.reduce((s, i) => s + i.count, 0);
    return { bodies, issues, totalIssues: total, ok: issues.length === 0 };
  };
  const handle: WaterHandle = {
    group,
    riverMesh,
    poolMesh,
    streamMesh,
    noiseTex,
    triangleCount,
    waterRockCount: rockCount,
    lastAudit: { bodies: {}, issues: [], totalIssues: 0, ok: true },
    audit: () => {
      handle.lastAudit = runAudit();
      return handle.lastAudit;
    },
    setDebug: (on: boolean) => {
      debugActive = on;
      if (debugGroup) debugGroup.visible = on;
      else if (on) buildDebug();
      if (debugInfoEl) debugInfoEl.style.display = on ? '' : 'none';
    },
    debugEnabled: () => debugActive,
    buildDebugInfo: () => buildDebug(),
    update: (
      sky: SkyState,
      pipeline: RenderPipeline,
      camera: THREE.PerspectiveCamera,
      elapsed: number,
      reflectionPlaneY = POOL.waterY,
      poolPlanarValid = true,
    ) => {
      camera.updateMatrixWorld();
      // 共享环境时间与 envUniforms 保持同步（lead 的 EnvironmentController 也会写入同一 uniform）
      envUniforms.uTime.value = elapsed;
      for (const m of mats) {
        const u = m.uniforms;
        const isPool = m === poolMat;
        u.uPlaneY.value = isPool ? POOL.waterY : reflectionPlaneY;
        u.uUsePlanar.value = isPool ? (poolPlanarValid ? 1 : 0) : 1;
        u.tScene.value = pipeline.sceneRT.texture;
        u.tDepth.value = pipeline.sceneRT.depthTexture;
        u.tReflection.value = pipeline.reflectionRT.texture;
        u.uReflectionMatrix.value.copy(pipeline.reflectionMatrix);
        u.uReflectionValid.value = pipeline.reflectionValid;
        u.uResolution.value.set(pipeline.width, pipeline.height);
        u.uCamPos.value.copy(camera.position);
        u.uNear.value = camera.near;
        u.uFar.value = camera.far;
        u.uViewMat.value.copy(camera.matrixWorldInverse);
        u.uSunDir.value.copy(sky.sunDir);
        u.uSunColor.value.copy(sky.sunColor).multiplyScalar(sky.sunIntensity * 0.34);
        u.uSkyZenith.value.copy(sky.zenith);
        u.uSkyHorizon.value.copy(sky.horizon);
        u.uSkyMid.value.copy(sky.midSky);
        u.uFogColor.value.copy(sky.fogColor);
        u.uFogDensity.value = sky.fogDensity;
      }
      if (debugGroup && debugActive) {
        debugMatPulse.opacity = 0.55 + 0.35 * Math.sin(elapsed * 3.0);
      }
    },
  };

  // -------------------------------------------------------------------------
  // Water Debug Mode 可视化
  // -------------------------------------------------------------------------
  let debugActive = false;
  let debugGroup: THREE.Group | null = null;
  const debugMatPulse = new THREE.LineBasicMaterial({ color: 0xff3355, depthTest: false, transparent: true, opacity: 0.8 });
  let debugInfoEl: HTMLDivElement | null = null;

  const buildDebug = () => {
    debugGroup = new THREE.Group();
    debugGroup.name = 'water-debug';
    const addObj = (o: THREE.Object3D) => {
      o.layers.set(WATER_DEBUG_LAYER);
      o.renderOrder = 60;
      o.frustumCulled = false;
      debugGroup!.add(o);
    };
    // 1) 水体网格线框（黄）：参与深度测试，避免远处上游溪流看起来悬浮在崖壁/树冠之上
    for (const mesh of [poolMesh, riverMesh, streamMesh]) {
      const wf = new THREE.WireframeGeometry(mesh.geometry);
      const ls = new THREE.LineSegments(wf, makeLineMat(0xffd24a, 0.55, true));
      addObj(ls);
    }
    // 2) 水域边界（青）：抬升 12cm 并参与深度测试（被岩壁遮挡的远处上游溪流边界不会浮在崖壁上）
    const bdy = [poolBuilt.boundary[0], riverBuilt.boundary[0], riverBuilt.boundary[1], streamBuilt.boundary[0], streamBuilt.boundary[1]];
    for (const line of bdy) addObj(polyLine(line, 0x35e0ff, 0.9, true, 0.12));
    // 3) 法线（绿）：水面网格顶点法线（向上）+ 瀑布流向（品红）
    const normalPts: number[] = [];
    for (const mesh of [riverMesh, poolMesh, streamMesh]) {
      const p = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      const stepN = mesh === poolMesh ? 18 : 20;
      for (let i = 0; i < p.count; i += stepN) {
        const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
        normalPts.push(x, y, z, x, y + 0.65, z);
      }
    }
    const nGeo = new THREE.BufferGeometry();
    nGeo.setAttribute('position', new THREE.Float32BufferAttribute(normalPts, 3));
    addObj(new THREE.LineSegments(nGeo, makeLineMat(0x55ff88, 0.75, true)));
    // 4) 地形高度探针（蓝）：边界外侧 0.7m 处地形高度到水面高度的竖线
    const probePts: number[] = [];
    const addProbe = (x: number, y: number, z: number) => {
      probePts.push(x, y - 0.35, z, x, heightAt(x, z), z);
    };
    const loop = poolBuilt.boundary[0];
    for (let i = 0; i < loop.length; i += 3 * 3) {
      const dx = loop[i] - POOL.x;
      const dz = loop[i + 2] - POOL.z;
      const l = Math.hypot(dx, dz) || 1;
      addProbe(loop[i] + (dx / l) * 0.7, loop[i + 1], loop[i + 2] + (dz / l) * 0.7);
    }
    for (const line of [riverBuilt.boundary[0], riverBuilt.boundary[1], streamBuilt.boundary[0], streamBuilt.boundary[1]]) {
      for (let i = 0; i < line.length; i += 3 * 5) addProbe(line[i], line[i + 1] + 0.07, line[i + 2]);
    }
    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.Float32BufferAttribute(probePts, 3));
    addObj(new THREE.LineSegments(pGeo, makeLineMat(0x4a9bff, 0.9, true)));
    // 5) 交叉 / 越界位置（红，闪烁点）
    const audit = handle.audit();
    handle.lastAudit = audit;
    const bad: number[] = [];
    for (const iss of audit.issues) {
      const [x, y, z] = iss.sample;
      bad.push(x, y + 0.05, z, x, y + 0.9, z);
      bad.push(x - 0.5, y + 0.45, z, x + 0.5, y + 0.45, z);
      bad.push(x, y + 0.45, z - 0.5, x, y + 0.45, z + 0.5);
    }
    const bGeo = new THREE.BufferGeometry();
    bGeo.setAttribute('position', new THREE.Float32BufferAttribute(bad.length ? bad : [0, -999, 0, 0, -999, 0], 3));
    addObj(new THREE.LineSegments(bGeo, debugMatPulse));
    // 6) 瀑布出口与流向（品红）
    const flowPts: number[] = [];
    const lipX = WATERFALL.x;
    flowPts.push(lipX, streamSurfaceY(-151.6), -151.6, lipX, POOL.waterY + 0.05, WATERFALL.baseZ + 1.2);
    for (const sx of [-4.5, 4.5]) {
      flowPts.push(lipX + sx, streamSurfaceY(-151.6) - 0.4, -151.45, WATERFALL.x + sx * 1.3, POOL.waterY + 0.05, WATERFALL.baseZ + 0.9);
    }
    for (let k = 0; k < 5; k++) {
      const y0 = 30 - k * 4.2;
      const z0 = -151.6 + (k / 5) * 19.0;
      flowPts.push(lipX, y0, z0, lipX, y0 - 2.4, z0 + 0.9);
      flowPts.push(lipX, y0 - 2.4, z0 + 0.9, lipX - 0.5, y0 - 2.0, z0 + 0.6);
      flowPts.push(lipX, y0 - 2.4, z0 + 0.9, lipX + 0.5, y0 - 2.0, z0 + 0.6);
    }
    const fGeo = new THREE.BufferGeometry();
    fGeo.setAttribute('position', new THREE.Float32BufferAttribute(flowPts, 3));
    addObj(new THREE.LineSegments(fGeo, makeLineMat(0xff44dd, 0.95, true)));
    // 7) 河流出口（水潭与河道衔接位置）标记：仅出口扇区
    const mouthMark: number[] = [];
    for (let i = 0; i < POOL_RIM_SEG; i++) {
      const a = -Math.PI + (i / POOL_RIM_SEG) * Math.PI * 2;
      if (!isPoolMouthAngle(a)) continue;
      const r = poolRimRadiusAt(a);
      const x = POOL.x + Math.cos(a) * r;
      const z = POOL.z + Math.sin(a) * r;
      mouthMark.push(x, POOL.waterY + 0.1, z, x, POOL.waterY + 1.4, z);
    }
    const mGeo = new THREE.BufferGeometry();
    mGeo.setAttribute('position', new THREE.Float32BufferAttribute(mouthMark, 3));
    addObj(new THREE.LineSegments(mGeo, makeLineMat(0xffffff, 0.35)));

    scene.add(debugGroup);

    // 文本信息面板
    debugInfoEl = document.createElement('div');
    debugInfoEl.id = 'water-debug-info';
    debugInfoEl.style.cssText =
      'position:fixed;left:12px;bottom:12px;z-index:40;font:12px/1.5 ui-monospace,Menlo,monospace;color:#d8f6ff;background:rgba(4,14,20,0.82);padding:8px 10px;border:1px solid rgba(90,200,255,0.4);border-radius:6px;pointer-events:none;max-width:420px;white-space:pre-wrap';
    const lines = [
      'Water Debug Mode（G 关闭）',
      '黄=水体网格  青=水域边界  绿=法线  蓝=地形高度探针  品红=瀑布流向  红=交叉/悬空',
      `审计：${audit.ok ? '通过（0 处穿模）' : `发现 ${audit.totalIssues} 处问题`}`,
      ...Object.entries(audit.bodies).map(([k, v]) => `  ${k}: ${v.vertices} 顶点 / ${v.triangles} 三角形 / 边界 ${v.boundaryVerts}`),
      ...audit.issues.map((i) => `  ! ${i.kind} @ ${i.body} ×${i.count} worst=${i.worst}m (${i.sample.map((n) => n.toFixed(1)).join(', ')})`),
    ];
    debugInfoEl.textContent = lines.join('\n');
    debugInfoEl.style.display = debugActive ? '' : 'none';
    document.body.appendChild(debugInfoEl);
    debugGroup.visible = debugActive;
  };

  // 启动即执行一次审计并把结果打到控制台（Debug 默认关闭）
  handle.lastAudit = runAudit();
  if (!handle.lastAudit.ok) {
    console.warn('[WaterBoundary] 审计发现问题:', JSON.stringify(handle.lastAudit.issues));
  } else {
    console.info('[WaterBoundary] 审计通过：所有水体边界与地形吻合');
  }

  return handle;
}

export { clamp, isInsidePoolWater };
