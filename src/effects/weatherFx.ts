import * as THREE from 'three';
import { EFFECT_LAYER } from '../core/pipeline';
import { clamp, RNG } from '../core/noise';
import { envUniforms } from '../world/envUniforms';

/**
 * 天气视觉粒子（雨滴雨丝）：
 *   - 约 1400 条相机环绕的雨丝，全部顶点动画（GPU 计算下落 / 风向倾斜 / 相机卷绕），
 *     CPU 每帧只设置一个 uniform（雨量）与可见性。
 *   - 雨量由 envUniforms.uWeatherRain 控制：0 时整组隐藏（零 draw call / 零开销），
 *     雨量越大参与下落的雨丝越多（按实例 rank 平滑显现），并随风向 / 风力倾斜。
 *   - 1 个 draw call；EFFECT_LAYER 通道内深度测试，被前景地形 / 树木遮挡。
 *
 * 雨声、雨滴在水面 / 地面产生的涟漪分别由音频引擎与水体着色器负责。
 */
export interface WeatherFxHandle {
  group: THREE.Group;
  update(camera: THREE.PerspectiveCamera, elapsed: number, dt: number): void;
  particleCount: number;
  setEnabled?(v: boolean): void;
}

const RAIN_COUNT = 1400;
const VOLUME_X = 28;
const VOLUME_Y = 19;
const VOLUME_Z = 28;

const rainVertex = /* glsl */ `
attribute vec3 aSeed;
attribute vec4 aParams; // x: 速度系数, y: 长度系数, z: 活跃优先级, w: 粗细/亮度
uniform float uTime;
uniform vec2 uWindDir;
uniform float uWindStrength;
uniform float uWindBase;
uniform float uWindGust;
uniform float uRain;
uniform vec3 uVolume;
uniform vec3 uOriginLift;
varying vec2 vUv;
varying float vAlpha;

void main() {
  vUv = uv;
  // 风驱动的水平漂移 + 重力下落
  float wStr = uWindStrength + uWindGust * 1.35 + uWindBase * 0.3;
  vec2 windVel = uWindDir * (uWindStrength * 2.6 + uWindGust * 7.0 + uWindBase * 1.2);
  float fallSpeed = 13.5 + aParams.x * 7.5;
  vec3 vel = vec3(windVel.x, -fallSpeed, windVel.y);

  // 以相机为中心的空间卷绕盒：雨丝始终围绕相机，且随相机移动保持连续
  vec3 box = uVolume;
  vec3 origin = vec3(cameraPosition.x, cameraPosition.y, cameraPosition.z) - vec3(box.x * 0.5, 3.6, box.z * 0.5) + uOriginLift;
  float tOff = aSeed.y * 17.0 + aSeed.z * 5.0;
  vec3 p = aSeed * box + vel * (uTime + tOff);
  vec3 rel = mod(p - origin, box);
  vec3 pos = origin + rel;

  // 雨丝沿速度方向拉长，并在屏幕空间朝相机展开（始终面向相机）
  vec4 vdir = viewMatrix * vec4(normalize(vel), 0.0);
  vec2 sd = normalize(vdir.xy + vec2(0.0, -0.0001));
  vec2 pd = vec2(-sd.y, sd.x);
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
  vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
  float len = (0.34 + aParams.y * 0.56) * (0.78 + clamp(wStr, 0.0, 1.8) * 0.3);
  float wid = 0.011 + aParams.w * 0.011;
  vec3 wp = pos
    + right * (pd.x * position.x * wid + sd.x * position.y * len)
    + up * (pd.y * position.x * wid + sd.y * position.y * len);

  // 按雨量显示前 rain 比例的雨丝（rank 阈值平滑过渡）；贴近镜头的雨丝淡出，避免遮挡视野
  float thr = uRain * 0.9 - 0.03;
  float rankFade = 1.0 - smoothstep(thr, thr + 0.12, aParams.z);
  float dist = distance(wp, cameraPosition);
  float fadeNear = smoothstep(0.9, 3.2, dist);
  float fadeFar = 1.0 - smoothstep(14.0, 23.0, dist);
  float rainOn = smoothstep(0.0, 0.14, uRain);
  vAlpha = rankFade * fadeNear * fadeFar * rainOn * (0.24 + 0.32 * aParams.w);

  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

const rainFragment = /* glsl */ `
uniform vec3 uColor;
varying vec2 vUv;
varying float vAlpha;
void main() {
  float edge = smoothstep(0.0, 0.34, vUv.x) * smoothstep(1.0, 0.66, vUv.x);
  float along = smoothstep(0.0, 0.2, vUv.y) * smoothstep(1.0, 0.42, vUv.y);
  float a = edge * along * vAlpha;
  if (a < 0.003) discard;
  gl_FragColor = vec4(uColor, a);
}
`;

export function createWeatherFx(scene: THREE.Scene): WeatherFxHandle {
  const group = new THREE.Group();
  group.name = 'weather-fx';
  group.visible = false;
  scene.add(group);

  const rng = new RNG(0x7a1d);
  const base = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = base.index;
  geo.setAttribute('position', base.getAttribute('position'));
  geo.setAttribute('uv', base.getAttribute('uv'));
  const seed = new Float32Array(RAIN_COUNT * 3);
  const params = new Float32Array(RAIN_COUNT * 4);
  for (let i = 0; i < RAIN_COUNT; i++) {
    seed[i * 3] = rng.float(0, 1);
    seed[i * 3 + 1] = rng.float(0, 1);
    seed[i * 3 + 2] = rng.float(0, 1);
    params[i * 4] = rng.float(0, 1); // 下落速度系数
    params[i * 4 + 1] = rng.float(0, 1); // 长度系数
    params[i * 4 + 2] = rng.float(0, 1); // 活跃优先级（决定多小雨量时出现）
    params[i * 4 + 3] = rng.float(0, 1); // 粗细/亮度
  }
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 3));
  geo.setAttribute('aParams', new THREE.InstancedBufferAttribute(params, 4));
  geo.instanceCount = RAIN_COUNT;

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uWindDir: envUniforms.uWindDir,
      uWindStrength: envUniforms.uWindStrength,
      uWindBase: envUniforms.uWindBase,
      uWindGust: envUniforms.uWindGust,
      uRain: { value: 0 },
      uColor: { value: new THREE.Color(0.78, 0.9, 1.06) },
      uVolume: { value: new THREE.Vector3(VOLUME_X, VOLUME_Y, VOLUME_Z) },
      uOriginLift: { value: new THREE.Vector3(0, 0, 0) },
    },
    vertexShader: rainVertex,
    fragmentShader: rainFragment,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
    side: THREE.DoubleSide,
    fog: false,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'rain-streaks';
  mesh.layers.set(EFFECT_LAYER);
  mesh.renderOrder = 18;
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  group.add(mesh);

  let enabled = true;
  let rainSmooth = 0;
  const tmpColor = new THREE.Color();

  const handle: WeatherFxHandle = {
    group,
    particleCount: RAIN_COUNT,
    setEnabled(v: boolean) {
      enabled = v;
    },
    update(camera: THREE.PerspectiveCamera, elapsed: number, dt: number) {
      // 轻微平滑，避免雨量 uniform 阶跃（env 控制器本身已是平滑过渡）
      const target = enabled ? clamp(envUniforms.uWeatherRain.value, 0, 1) : 0;
      rainSmooth += (target - rainSmooth) * (1 - Math.exp(-Math.max(dt, 0) * 6));
      const visible = rainSmooth > 0.012;
      if (group.visible !== visible) group.visible = visible;
      if (!visible) return;
      const u = mat.uniforms;
      u.uTime.value = elapsed;
      u.uRain.value = rainSmooth;
      // 阴雨天雨丝略偏冷灰，随日照压暗调整亮度（线性 HDR 空间）
      const dim = clamp(envUniforms.uSunDim.value, 0, 1);
      const b = 1.05 - dim * 0.32;
      tmpColor.setRGB(0.76 * b, 0.88 * b, 1.04 * b);
      u.uColor.value.copy(tmpColor);
      void camera;
    },
  };
  return handle;
}
