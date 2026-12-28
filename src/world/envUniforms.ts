import * as THREE from 'three';

/**
 * 统一环境状态（风 / 天气 / 玩家交互）的共享 uniform 与类型定义。
 *
 * 所有视觉系统（草地、树木、林下植被、水面、瀑布、雨、地形、粒子）都读取这一份
 * uniform 对象，由 `EnvironmentController` 每帧统一写入 —— 保证“同一个风场驱动所有摆动”，
 * 同时避免各模块各自维护状态造成额外 CPU 开销。
 */

export type WeatherKind = 'sunny' | 'cloudy' | 'fog' | 'rain';

export const WEATHER_INFO: Record<WeatherKind, { name: string; en: string; icon: string }> = {
  sunny: { name: '晴朗', en: 'Clear', icon: '☀' },
  cloudy: { name: '多云', en: 'Cloudy', icon: '☁' },
  fog: { name: '轻雾', en: 'Misty', icon: '≈' },
  rain: { name: '小雨', en: 'Light Rain', icon: '☂' },
};

export const WEATHER_ORDER: WeatherKind[] = ['sunny', 'cloudy', 'fog', 'rain'];

export type WindLevel = 'breeze' | 'normal' | 'strong' | 'gust';

export const WIND_LEVEL_NAMES: Record<WindLevel, string> = {
  breeze: '微风',
  normal: '和风',
  strong: '强风',
  gust: '阵风',
};

export interface WindSnapshot {
  /** 风向单位向量（世界 xz 平面，风吹去的方向） */
  dirX: number;
  dirZ: number;
  /** 风向角（弧度） */
  angle: number;
  /** 当前有效风力（0..~1.5） */
  strength: number;
  /** 缓慢变化的基准风力（不含阵风） */
  base: number;
  /** 当前阵风包络 0..1（全局阵风与局地传播阵风的最大值，供音频 / HUD / 状态分级使用） */
  gust: number;
  /** 局地传播阵风（在草地上扫过的阵风前沿）的包络峰值 0..~1.2 */
  localGust: number;
  /** 等级分类 */
  level: WindLevel;
  levelName: string;
  /** 供着色器使用的摆动响应倍率（0.26 + strength*0.95） */
  sway: number;
}

export interface WeatherSnapshot {
  /** 当前混合后的天气参数 */
  cloudCover: number;
  rain: number;
  fog: number;
  wetness: number;
  dim: number;
  /** 当前目标天气（过渡中的目标） */
  kind: WeatherKind;
  target: WeatherKind;
  transitioning: boolean;
  /** 自动调度是否开启 */
  auto: boolean;
}

export interface EnvSnapshot {
  time: number;
  wind: WindSnapshot;
  weather: WeatherSnapshot;
  /** 玩家所在地的区域风力倍率（约 0.6..1.4） */
  regionWind: number;
  /** 相机靠近瀑布的程度 0..1 */
  fallsProximity: number;
}

/** 玩家每帧交互信息（由主循环传入） */
export interface EnvPlayerInfo {
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  speed: number;
  inWater: boolean;
  waterDepth: number;
}

export const envUniforms = {
  uTime: { value: 0 },
  // ---- 风场 ----
  uWindDir: { value: new THREE.Vector2(0.8, 0.6) },
  uWindStrength: { value: 0.42 },
  uWindBase: { value: 0.42 },
  uWindGust: { value: 0 },
  /** 沿风向累计的行进波相位（单位：米）；波峰位置 = (dot(xz, dir) - uWindWave) */
  uWindWave: { value: 0 },
  /** 阵风波波长（米） */
  uWindWaveLen: { value: 34 },
  /** 摆动响应倍率 */
  uWindSway: { value: 0.66 },
  /** 区域风力倍率图（64×64 RGBA，R 通道 0..1 → shader 中 0.55 + r*0.85） */
  uWindRegionTex: { value: null as THREE.Texture | null },
  uWindRegionMin: { value: new THREE.Vector2(-256, -256) },
  uWindRegionInvSize: { value: 1 / 512 },
  // ---- 局地阵风（最多 3 条同时存在，由 EnvironmentController 生成并沿方向传播）----
  /** uGustA[i] = (起点 x, 起点 z, 方向 x, 方向 z) */
  uGustA: { value: [new THREE.Vector4(0, 0, 1, 0), new THREE.Vector4(0, 0, 1, 0), new THREE.Vector4(0, 0, 1, 0)] },
  /** uGustB[i] = (已传播距离 m, 侧向半径 m, 时间包络后的强度, 前沿宽度 m) */
  uGustB: { value: [new THREE.Vector4(0, 1, 0, 1), new THREE.Vector4(0, 1, 0, 1), new THREE.Vector4(0, 1, 0, 1)] },
  /** 当前活跃的局地阵风数量（活跃阵风被紧凑打包在 uGustA/B 的前 N 个槽位，顶点着色器只循环 N 次） */
  uGustCount: { value: 0 },
  // ---- 天气 ----
  uWeatherRain: { value: 0 },
  uWeatherCloud: { value: 0 },
  uWeatherFog: { value: 0 },
  uWetness: { value: 0 },
  uSunDim: { value: 0 },
  // ---- 玩家交互 ----
  /** 玩家脚底世界坐标 */
  uPlayerPos: { value: new THREE.Vector3(0, -999, 0) },
  /** 最近移动速度（平滑） */
  uPlayerVel: { value: new THREE.Vector3() },
  /** 推倒草丛的方向力：x/z = 平滑后的速度分量，y = 速度大小（缓慢衰减） */
  uPlayerBend: { value: new THREE.Vector3() },
  /** 水面涟漪环：x, z = 世界坐标；z 分量存起始时间（elapsed）；w = 强度。age = uTime - birth */
  uPlayerRipple0: { value: new THREE.Vector4(0, 0, -99, 0) },
  uPlayerRipple1: { value: new THREE.Vector4(0, 0, -99, 0) },
  uPlayerRipple2: { value: new THREE.Vector4(0, 0, -99, 0) },
  /** 相机靠近瀑布的程度 0..1 */
  uFallsProximity: { value: 0 },
  /** 瀑布落点 xz（用于着色的水雾 / 湿区） */
  uFallsFocus: { value: new THREE.Vector2(-42, -140) },
};

/**
 * 着色器共用的环境 GLSL 片段（需在各材质的 vertex shader 中声明 uniform 后引入）。
 * 约定：在 `#include <common>` 之后插入 uniforms，在需要处调用这些函数。
 */
export const GLSL_ENV_WIND_UNIFORMS = /* glsl */ `
uniform float uTime;
uniform vec2 uWindDir;
uniform float uWindStrength;
uniform float uWindBase;
uniform float uWindGust;
uniform float uWindWave;
uniform float uWindWaveLen;
uniform float uWindSway;
uniform sampler2D uWindRegionTex;
uniform vec2 uWindRegionMin;
uniform float uWindRegionInvSize;
uniform float uWetness;
uniform vec4 uGustA[3];
uniform vec4 uGustB[3];
uniform int uGustCount;
`;

export const GLSL_ENV_WIND_FUNCS = /* glsl */ `
float envRegionWind(vec2 xz) {
  vec2 uv = clamp((xz - uWindRegionMin) * uWindRegionInvSize, 0.0, 1.0);
  return 0.55 + texture2D(uWindRegionTex, uv).r * 0.85;
}
float envHash21(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
// 2D 平滑值噪声（用于风浪相位扭曲与阵风斑块包络，打破单一正弦的规则周期感）
float envNoise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(envHash21(i), envHash21(i + vec2(1.0, 0.0)), u.x),
             mix(envHash21(i + vec2(0.0, 1.0)), envHash21(i + vec2(1.0, 1.0)), u.x), u.y);
}
/**
 * 多尺度不规则行进风浪（0..~1.4）：
 *   wave A 沿主风向（波长 uWindWaveLen）、wave B 偏转 +37°（1.72× 频）、wave C 偏转 -57°（3.05× 频），
 *   三组波以不同速度沿各自方向推进，并被低频噪声扭曲相位；再乘以噪声斑块包络。
 *   不同空间位置的波峰不会同时到达 —— 避免“整片草地像水面一样规则起伏”。
 */
float envWaveField(vec2 xz) {
  // 1 次纹理采样（区域纹理的 G/B 通道为可平铺周期噪声，uv*4 Repeat）：G=相位扭曲，B=斑块包络；替代逐顶点值噪声 ALU
  vec2 uv = (xz - uWindRegionMin) * uWindRegionInvSize;
  vec2 nz = texture2D(uWindRegionTex, uv * 4.0 + vec2(uWindWave * 0.0011, -uWindWave * 0.0008)).gb;
  vec2 p1 = uWindDir;
  vec2 p2 = vec2(-uWindDir.y, uWindDir.x);
  vec2 dB = p1 * 0.80 + p2 * 0.60;
  float k1 = 6.2831853 / uWindWaveLen;
  float k2 = k1 * 1.72;
  float ph = nz.x * 6.2831853;
  float wA = 0.5 + 0.5 * sin(dot(xz, p1) * k1 - uWindWave + ph);
  float wB = 0.5 + 0.5 * sin(dot(xz, dB) * k2 - uWindWave * 1.43 + ph * 1.7 + 1.9);
  float w = wA * wA * 0.54 + wB * wB * 0.46;
  float blotch = 0.35 + 0.65 * smoothstep(0.16, 0.84, nz.y);
  return w * (0.55 + 0.85 * blotch);
}
/**
 * 局地传播阵风：返回 vec3(方向 x * 包络, 方向 z * 包络, 包络总和)。
 * 每条阵风由起点 A.xy + 方向 A.zw 以 B.x 距离向前推进，前沿宽度 B.w，
 * 侧向半径 B.y，强度 B.z（含起始 / 峰值 / 衰减时间包络）。
 * 前沿前方 2.4w 处平滑渐起，峰值过后在 3w 内缓慢拖尾恢复。
 */
vec4 envLocalGust(vec2 xz) {
  // 返回 vec4(方向 x * 包络, 方向 z * 包络, 包络总和, 前沿过后恢复区的拖尾包络)
  vec4 acc = vec4(0.0);
  // 活跃阵风紧凑排在前 uGustCount 个槽位：没有阵风时 0 次循环，通常只有 1 条阵风 → 只算 1 次
  for (int i = 0; i < 3; i++) {
    if (i >= uGustCount) break;
    vec4 A = uGustA[i];
    vec4 B = uGustB[i];
    vec2 rel = xz - A.xy;
    float along = dot(rel, A.zw);
    float across = dot(rel, vec2(-A.w, A.z));
    float fc = along - B.x;
    float w = B.w;
    float front = smoothstep(-w * 2.4, w * 0.3, fc) * (1.0 - smoothstep(w * 0.4, w * 3.0, fc));
    float lat = 1.0 - smoothstep(B.y * 0.4, B.y, abs(across));
    float e = front * lat * B.z;
    // 前沿刚经过（fc ∈ [-0.2w, 3w]）的恢复区：用于草叶的弹性回摆 / 缓慢恢复
    float rear = (1.0 - smoothstep(0.0, w * 3.0, fc)) * smoothstep(-w * 0.35, w * 0.15, fc) * lat * B.z;
    acc.xy += A.zw * e;
    acc.z += e;
    acc.w += rear;
  }
  return acc;
}
// 单波 + 噪声斑块版本（乔木 / 针叶 / 树皮等非柔叶材质使用，节省 1 次 sin）
float envWaveField1(vec2 xz) {
  vec2 uv = (xz - uWindRegionMin) * uWindRegionInvSize;
  vec2 nz = texture2D(uWindRegionTex, uv * 4.0 + vec2(uWindWave * 0.0011, -uWindWave * 0.0008)).gb;
  float k1 = 6.2831853 / uWindWaveLen;
  float wA = 0.5 + 0.5 * sin(dot(xz, uWindDir) * k1 - uWindWave + nz.x * 6.2831853);
  float blotch = 0.35 + 0.65 * smoothstep(0.16, 0.84, nz.y);
  return (wA * wA * 0.82 + 0.14) * (0.55 + 0.8 * blotch);
}
float envWavePhase(vec2 xz) {
  return dot(xz, uWindDir) * (6.2831853 / uWindWaveLen) - uWindWave;
}
// 兼容保留：单波 0..1 尖峰
float envWave(vec2 xz) {
  float w = 0.5 + 0.5 * sin(envWavePhase(xz) + envNoise2(xz * 0.05 + uWindWave * 0.01) * 4.0);
  return w * w;
}
// 带局部湍流的局地风向（同一风场，各位置略有偏转）
vec2 envWindLocal(vec2 xz, float phase) {
  float ang = sin(xz.x * 0.031 + xz.y * 0.017 + phase + uTime * 0.21) * 0.38
            + sin(xz.y * 0.047 - xz.x * 0.013 - uTime * 0.17 + phase * 1.7) * 0.28;
  float ca = cos(ang);
  float sa = sin(ang);
  return vec2(uWindDir.x * ca - uWindDir.y * sa, uWindDir.x * sa + uWindDir.y * ca);
}
float envWindPower(vec2 xz, float phase, float gustBias) {
  float reg = envRegionWind(xz);
  float wave = envWaveField(xz);
  float front = uWindGust * (0.25 + 0.75 * wave) * (1.0 + gustBias);
  return (uWindBase * 0.5 + wave * wave * (0.25 + uWindBase * 0.55) + front * 0.95 + 0.08) * uWindSway * reg;
}
`;
