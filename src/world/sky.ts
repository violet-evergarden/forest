import * as THREE from 'three';
import { clamp, lerp } from '../core/noise';

export type TimeOfDay = 'dawn' | 'noon' | 'dusk';

export interface SkyState {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  sunIntensity: number;
  sunDiscIntensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  zenith: THREE.Color;
  horizon: THREE.Color;
  midSky: THREE.Color;
  cloudLit: THREE.Color;
  cloudShade: THREE.Color;
  fogColor: THREE.Color;
  fogDensity: number;
  exposure: number;
  envIntensity: number;
  godRay: number;
  shaftStrength: number;
  firefly: number;
  pollen: number;
  butterfly: number;
  dapple: number;
  dappleTint: THREE.Color;
  cloudiness: number;
  mistBrightness: number;
}

export interface TimePresetInfo {
  id: TimeOfDay;
  name: string;
  en: string;
  hint: string;
  icon: string;
}

export const TIME_PRESETS: Record<TimeOfDay, TimePresetInfo> = {
  dawn: { id: 'dawn', name: '清晨', en: 'Dawn', hint: '金色晨光穿过薄雾与林冠', icon: '☀' },
  noon: { id: 'noon', name: '正午', en: 'Noon', hint: '明亮通透，树影清晰而短促', icon: '◉' },
  dusk: { id: 'dusk', name: '黄昏', en: 'Dusk', hint: '暮色染红山谷，萤火在林间亮起', icon: '☾' },
};

export const TIME_ORDER: TimeOfDay[] = ['dawn', 'noon', 'dusk'];

function makeState(raw: {
  sunDir: [number, number, number];
  sunColor: number;
  sunIntensity: number;
  sunDiscIntensity: number;
  hemiSky: number;
  hemiGround: number;
  hemiIntensity: number;
  zenith: number;
  horizon: number;
  midSky: number;
  cloudLit: number;
  cloudShade: number;
  fogColor: number;
  fogDensity: number;
  exposure: number;
  envIntensity: number;
  godRay: number;
  shaftStrength: number;
  firefly: number;
  pollen: number;
  butterfly: number;
  dapple: number;
  dappleTint: number;
  cloudiness: number;
  mistBrightness: number;
}): SkyState {
  return {
    sunDir: new THREE.Vector3(...raw.sunDir).normalize(),
    sunColor: new THREE.Color(raw.sunColor),
    sunIntensity: raw.sunIntensity,
    sunDiscIntensity: raw.sunDiscIntensity,
    hemiSky: new THREE.Color(raw.hemiSky),
    hemiGround: new THREE.Color(raw.hemiGround),
    hemiIntensity: raw.hemiIntensity,
    zenith: new THREE.Color(raw.zenith),
    horizon: new THREE.Color(raw.horizon),
    midSky: new THREE.Color(raw.midSky),
    cloudLit: new THREE.Color(raw.cloudLit),
    cloudShade: new THREE.Color(raw.cloudShade),
    fogColor: new THREE.Color(raw.fogColor),
    fogDensity: raw.fogDensity,
    exposure: raw.exposure,
    envIntensity: raw.envIntensity,
    godRay: raw.godRay,
    shaftStrength: raw.shaftStrength,
    firefly: raw.firefly,
    pollen: raw.pollen,
    butterfly: raw.butterfly,
    dapple: raw.dapple,
    dappleTint: new THREE.Color(raw.dappleTint),
    cloudiness: raw.cloudiness,
    mistBrightness: raw.mistBrightness,
  };
}

const PRESET_STATES: Record<TimeOfDay, SkyState> = {
  dawn: makeState({
    sunDir: [0.46, 0.285, -0.84],
    sunColor: 0xffdfb8,
    sunIntensity: 5.8,
    sunDiscIntensity: 18.0,
    hemiSky: 0x93bfe6,
    hemiGround: 0x3d3128,
    hemiIntensity: 0.78,
    zenith: 0x3c6ea9,
    horizon: 0xf6c9a3,
    midSky: 0x8ab6d8,
    cloudLit: 0xffe2c2,
    cloudShade: 0x7b88a6,
    fogColor: 0xb2c1c2,
    fogDensity: 0.0020,
    exposure: 0.76,
    envIntensity: 0.46,
    godRay: 0.42,
    shaftStrength: 0.62,
    firefly: 0.45,
    pollen: 0.85,
    butterfly: 0.9,
    dapple: 1.0,
    dappleTint: 0xffe3b8,
    cloudiness: 0.44,
    mistBrightness: 0.95,
  }),
  noon: makeState({
    sunDir: [0.2, 0.93, -0.31],
    sunColor: 0xfff1d8,
    sunIntensity: 6.0,
    sunDiscIntensity: 22.0,
    hemiSky: 0xb4d9fb,
    hemiGround: 0x4b3f32,
    hemiIntensity: 0.82,
    zenith: 0x2265c8,
    horizon: 0xbfdcf5,
    midSky: 0x74b0ee,
    cloudLit: 0xffffff,
    cloudShade: 0x9fb4cf,
    fogColor: 0xa9cce0,
    fogDensity: 0.0017,
    exposure: 0.62,
    envIntensity: 0.5,
    godRay: 0.22,
    shaftStrength: 0.28,
    firefly: 0.12,
    pollen: 0.7,
    butterfly: 1.0,
    dapple: 0.85,
    dappleTint: 0xfff1d2,
    cloudiness: 0.36,
    mistBrightness: 1.0,
  }),
  dusk: makeState({
    sunDir: [-0.74, 0.16, -0.66],
    sunColor: 0xff9e5e,
    sunIntensity: 5.6,
    sunDiscIntensity: 19.0,
    hemiSky: 0x6a7ac2,
    hemiGround: 0x352726,
    hemiIntensity: 0.68,
    zenith: 0x283876,
    horizon: 0xf38a52,
    midSky: 0xb36f8e,
    cloudLit: 0xffb27a,
    cloudShade: 0x574876,
    fogColor: 0xb87c68,
    fogDensity: 0.0031,
    exposure: 0.82,
    envIntensity: 0.4,
    godRay: 0.52,
    shaftStrength: 0.72,
    firefly: 1.0,
    pollen: 0.6,
    butterfly: 0.35,
    dapple: 0.55,
    dappleTint: 0xffa96a,
    cloudiness: 0.5,
    mistBrightness: 0.9,
  }),
};

function cloneState(s: SkyState): SkyState {
  return {
    ...s,
    sunDir: s.sunDir.clone(),
    sunColor: s.sunColor.clone(),
    hemiSky: s.hemiSky.clone(),
    hemiGround: s.hemiGround.clone(),
    zenith: s.zenith.clone(),
    horizon: s.horizon.clone(),
    midSky: s.midSky.clone(),
    cloudLit: s.cloudLit.clone(),
    cloudShade: s.cloudShade.clone(),
    fogColor: s.fogColor.clone(),
    dappleTint: s.dappleTint.clone(),
  };
}

function copyState(out: SkyState, src: SkyState) {
  out.sunDir.copy(src.sunDir);
  out.sunColor.copy(src.sunColor);
  out.sunIntensity = src.sunIntensity;
  out.sunDiscIntensity = src.sunDiscIntensity;
  out.hemiSky.copy(src.hemiSky);
  out.hemiGround.copy(src.hemiGround);
  out.hemiIntensity = src.hemiIntensity;
  out.zenith.copy(src.zenith);
  out.horizon.copy(src.horizon);
  out.midSky.copy(src.midSky);
  out.cloudLit.copy(src.cloudLit);
  out.cloudShade.copy(src.cloudShade);
  out.fogColor.copy(src.fogColor);
  out.fogDensity = src.fogDensity;
  out.exposure = src.exposure;
  out.envIntensity = src.envIntensity;
  out.godRay = src.godRay;
  out.shaftStrength = src.shaftStrength;
  out.firefly = src.firefly;
  out.pollen = src.pollen;
  out.butterfly = src.butterfly;
  out.dapple = src.dapple;
  out.dappleTint.copy(src.dappleTint);
  out.cloudiness = src.cloudiness;
  out.mistBrightness = src.mistBrightness;
}

function lerpState(out: SkyState, a: SkyState, b: SkyState, t: number) {
  out.sunDir.copy(a.sunDir).lerp(b.sunDir, t).normalize();
  out.sunColor.copy(a.sunColor).lerp(b.sunColor, t);
  out.sunIntensity = lerp(a.sunIntensity, b.sunIntensity, t);
  out.sunDiscIntensity = lerp(a.sunDiscIntensity, b.sunDiscIntensity, t);
  out.hemiSky.copy(a.hemiSky).lerp(b.hemiSky, t);
  out.hemiGround.copy(a.hemiGround).lerp(b.hemiGround, t);
  out.hemiIntensity = lerp(a.hemiIntensity, b.hemiIntensity, t);
  out.zenith.copy(a.zenith).lerp(b.zenith, t);
  out.horizon.copy(a.horizon).lerp(b.horizon, t);
  out.midSky.copy(a.midSky).lerp(b.midSky, t);
  out.cloudLit.copy(a.cloudLit).lerp(b.cloudLit, t);
  out.cloudShade.copy(a.cloudShade).lerp(b.cloudShade, t);
  out.fogColor.copy(a.fogColor).lerp(b.fogColor, t);
  out.fogDensity = lerp(a.fogDensity, b.fogDensity, t);
  out.exposure = lerp(a.exposure, b.exposure, t);
  out.envIntensity = lerp(a.envIntensity, b.envIntensity, t);
  out.godRay = lerp(a.godRay, b.godRay, t);
  out.shaftStrength = lerp(a.shaftStrength, b.shaftStrength, t);
  out.firefly = lerp(a.firefly, b.firefly, t);
  out.pollen = lerp(a.pollen, b.pollen, t);
  out.butterfly = lerp(a.butterfly, b.butterfly, t);
  out.dapple = lerp(a.dapple, b.dapple, t);
  out.dappleTint.copy(a.dappleTint).lerp(b.dappleTint, t);
  out.cloudiness = lerp(a.cloudiness, b.cloudiness, t);
  out.mistBrightness = lerp(a.mistBrightness, b.mistBrightness, t);
}

const skyVertex = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  gl_Position.z = gl_Position.w; // 始终位于最远处
}
`;

const skyFragment = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uMid;
uniform vec3 uCloudLit;
uniform vec3 uCloudShade;
uniform float uSunDisc;
uniform float uTime;
uniform float uCloudiness;
varying vec3 vDir;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0;
  float a = 0.52;
  mat2 rot = mat2(0.82, 0.57, -0.57, 0.82);
  for (int i = 0; i < 5; i++) {
    s += a * vnoise(p);
    p = rot * p * 2.03 + vec2(11.7, 3.1);
    a *= 0.5;
  }
  return s;
}

void main() {
  vec3 dir = normalize(vDir);
  float h = dir.y;
  float up = clamp(h, 0.0, 1.0);

  vec3 sky = mix(uHorizon, uMid, smoothstep(0.0, 0.24, pow(up, 0.7)));
  sky = mix(sky, uZenith, smoothstep(0.16, 0.78, up));

  // 太阳：内盘 + 多层光晕
  float sd = max(dot(dir, normalize(uSunDir)), 0.0);
  float disc = smoothstep(0.99945, 0.99985, sd);
  float halo = pow(sd, 520.0) * 1.1 + pow(sd, 56.0) * 0.24 + pow(sd, 9.0) * 0.08;
  sky += uSunColor * halo;
  sky += mix(uSunColor, vec3(1.0), 0.35) * disc * uSunDisc;

  // 层云：柔和的高空薄云，避免生硬的阈值边缘
  vec2 cuv = dir.xz / (max(h, 0.0) + 0.34);
  cuv = mat2(0.87, 0.49, -0.49, 0.87) * cuv;
  vec2 drift = vec2(uTime * 0.0052, uTime * 0.0024);
  float c1 = fbm(cuv * 0.62 + drift);
  float c2 = fbm(cuv * 1.45 - drift * 1.3 + 5.3);
  float c3 = fbm(cuv * 3.1 + drift * 0.6 + 11.1);
  float cloudRaw = c1 * 0.56 + c2 * 0.3 + c3 * 0.14;
  float th = 0.6 - uCloudiness * 0.2;
  float cloud = smoothstep(th, th + 0.3, cloudRaw);
  cloud = cloud * cloud * (3.0 - 2.0 * cloud);
  cloud *= smoothstep(0.02, 0.24, h) * (1.0 - smoothstep(0.82, 1.0, up) * 0.35);
  float lit = smoothstep(0.2, 0.9, pow(sd, 1.4) * 0.55 + cloudRaw * 0.55);
  vec3 cloudCol = mix(uCloudShade, uCloudLit, lit);
  cloudCol += uSunColor * pow(sd, 12.0) * 0.28;
  sky = mix(sky, cloudCol, cloud * 0.62);

  // 地平线雾带与地下半球的暗化
  float haze = pow(1.0 - clamp(abs(h), 0.0, 1.0), 8.0);
  sky = mix(sky, uHorizon * 1.02, haze * 0.58);
  if (h < 0.0) {
    sky = mix(sky, uHorizon * vec3(0.62, 0.62, 0.6), smoothstep(0.0, -0.22, h) * 0.75);
  }

  gl_FragColor = vec4(sky, 1.0);
}
`;

/** 天气输入（与 EnvironmentController 的 WeatherSnapshot 结构兼容，由主循环每帧传入） */
export interface SkyWeather {
  cloudCover: number;
  rain: number;
  fog: number;
  dim: number;
}

export interface SkySystem {
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  skyMesh: THREE.Mesh;
  current: SkyState;
  preset: TimeOfDay;
  envIntensity: number;
  /** 当前天气参数（平滑后的实际值，调试 / HUD 用） */
  readonly weather: { cloudCover: number; rain: number; fog: number; dim: number };
  setPreset(id: TimeOfDay, instant?: boolean): void;
  setWeather(w: SkyWeather): void;
  cycle(): TimeOfDay;
  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3, elapsed: number): void;
  getSunScreenPos(camera: THREE.PerspectiveCamera, out: THREE.Vector2): { visible: boolean; position: THREE.Vector2 };
}

export function createSky(renderer: THREE.WebGLRenderer, scene: THREE.Scene): SkySystem {
  // -----------------------------------------------------------------------
  // 天空：启动时把高质量程序化天空着色器烘焙为 HDR 立方体贴图（3 个时段各一张），
  // 运行时天空穹顶只做一次 textureCube 采样（约 0.5ms，相比实时 5 层 fbm 节省 ~5ms GPU）。
  // 同一张立方体贴图也直接用于 PMREM 环境光生成。
  // -----------------------------------------------------------------------
  const bakeUniforms = {
    uSunDir: { value: new THREE.Vector3(0.4, 0.3, -0.8) },
    uSunColor: { value: new THREE.Color(0xffffff) },
    uZenith: { value: new THREE.Color(0x3c6ea9) },
    uHorizon: { value: new THREE.Color(0xf6c9a3) },
    uMid: { value: new THREE.Color(0x8ab6d8) },
    uCloudLit: { value: new THREE.Color(0xffe2c2) },
    uCloudShade: { value: new THREE.Color(0x7b88a6) },
    uSunDisc: { value: 14.0 },
    uTime: { value: 12.0 },
    uCloudiness: { value: 0.56 },
  };
  const bakeMat = new THREE.ShaderMaterial({
    uniforms: bakeUniforms,
    vertexShader: skyVertex,
    fragmentShader: skyFragment,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
  const bakeScene = new THREE.Scene();
  const bakeDome = new THREE.Mesh(new THREE.SphereGeometry(50, 40, 24), bakeMat);
  bakeScene.add(bakeDome);

  const cubeMaps = new Map<TimeOfDay, { rt: THREE.WebGLCubeRenderTarget; tex: THREE.CubeTexture }>();
  const envMaps = new Map<TimeOfDay, THREE.Texture>();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const oldTarget = renderer.getRenderTarget();
  const oldAutoClear = renderer.autoClear;

  const bakePreset = (id: TimeOfDay) => {
    if (cubeMaps.has(id)) return;
    const s = PRESET_STATES[id];
    const u = bakeUniforms;
    u.uSunDir.value.copy(s.sunDir);
    u.uSunColor.value.copy(s.sunColor).multiplyScalar(0.95);
    u.uZenith.value.copy(s.zenith);
    u.uHorizon.value.copy(s.horizon);
    u.uMid.value.copy(s.midSky);
    u.uCloudLit.value.copy(s.cloudLit);
    u.uCloudShade.value.copy(s.cloudShade);
    u.uSunDisc.value = s.sunDiscIntensity;
    u.uTime.value = 12.0;
    u.uCloudiness.value = s.cloudiness;
    const rt = new THREE.WebGLCubeRenderTarget(512, {
      type: THREE.HalfFloatType,
      generateMipmaps: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    const cubeCam = new THREE.CubeCamera(0.1, 100, rt);
    renderer.autoClear = true;
    cubeCam.update(renderer, bakeScene);
    renderer.setRenderTarget(oldTarget);
    cubeMaps.set(id, { rt, tex: rt.texture });
    const envRT = pmrem.fromCubemap(rt.texture);
    envMaps.set(id, envRT.texture);
  };
  bakePreset('dawn');
  bakePreset('noon');
  bakePreset('dusk');
  renderer.autoClear = oldAutoClear;
  renderer.setRenderTarget(oldTarget);
  pmrem.dispose();

  // 运行时天空穹顶：单次立方体贴图采样 + 天气叠加（阴云灰幕 / 雨云斑驳 / 雾天泛白），
  // 仍然不恢复实时天空 fbm，只在采样结果上做低成本后处理。
  const skyMat = new THREE.ShaderMaterial({
    uniforms: {
      tCube: { value: cubeMaps.get('dawn')!.tex },
      uTime: { value: 0 },
      uOvercast: { value: 0 },
      uRain: { value: 0 },
      uFogAmt: { value: 0 },
      uDim: { value: 0 },
      uGrey: { value: new THREE.Color(0.72, 0.78, 0.82) },
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_Position.z = gl_Position.w;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform samplerCube tCube;
      uniform float uTime;
      uniform float uOvercast;
      uniform float uRain;
      uniform float uFogAmt;
      uniform float uDim;
      uniform vec3 uGrey;
      varying vec3 vDir;

      float skyHash(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      float skyNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(mix(skyHash(i), skyHash(i + vec2(1.0, 0.0)), u.x), mix(skyHash(i + vec2(0.0, 1.0)), skyHash(i + vec2(1.0, 1.0)), u.x), u.y);
      }

      void main() {
        vec3 d = normalize(vDir);
        vec3 c = textureCube(tCube, d).rgb;
        float ov = clamp(uOvercast, 0.0, 1.0);
        float up = smoothstep(-0.03, 0.36, d.y);
        // 缓慢流动的低频阴云明暗（只在云量/降雨时计算，晴天零成本）
        float cloudN = 0.5;
        if (ov > 0.01) {
          vec2 cuv = d.xz / (max(d.y, 0.0) + 0.34) * 1.25 + vec2(uTime * 0.0075, uTime * 0.0032);
          cloudN = skyNoise(cuv) * 0.62 + skyNoise(cuv * 2.25 + vec2(3.7, 9.1) - vec2(uTime * 0.004, 0.0)) * 0.38;
        }
        // 1) 去饱和并压向阴天灰白（保留一点原天空色相，避免死灰）
        float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
        vec3 greySky = mix(uGrey * 0.78, uGrey * (0.9 + 0.2 * cloudN), up);
        vec3 overcastCol = mix(vec3(luma), c, 0.32) * 0.74 + greySky * 0.3;
        c = mix(c, overcastCol, ov * (0.55 + 0.35 * up));
        // 2) 雨云：上半球低频深浅斑驳，略微压暗
        c *= 1.0 - uRain * up * (0.1 + 0.2 * cloudN);
        // 3) 轻雾：地平线附近提亮泛白（与 FogExp2 配合）
        float hz = pow(1.0 - clamp(abs(d.y), 0.0, 1.0), 5.0);
        c = mix(c, uGrey * 1.05, clamp(uFogAmt * 0.6 * (0.3 + 0.7 * hz), 0.0, 0.82));
        // 4) 整体光照压暗（与 sunLight/hemi 的 dim 同步）
        c *= 1.0 - uDim * 0.24;
        gl_FragColor = vec4(max(c, vec3(0.0)), 1.0);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,
    fog: false,
  });
  const skyGeo = new THREE.SphereGeometry(700, 32, 20);
  const skyMesh = new THREE.Mesh(skyGeo, skyMat);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -1000;
  skyMesh.name = 'sky-dome';
  scene.add(skyMesh);

  // 太阳光 + 阴影
  const sunLight = new THREE.DirectionalLight(0xffd19a, 3.5);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.near = 15;
  sunLight.shadow.camera.far = 290;
  sunLight.shadow.camera.left = -48;
  sunLight.shadow.camera.right = 48;
  sunLight.shadow.camera.top = 48;
  sunLight.shadow.camera.bottom = -48;
  sunLight.shadow.bias = -0.00035;
  sunLight.shadow.normalBias = 0.07;
  sunLight.shadow.radius = 1.6;
  scene.add(sunLight);
  scene.add(sunLight.target);

  const hemiLight = new THREE.HemisphereLight(0x9cc6ea, 0x4b3a2c, 0.82);
  scene.add(hemiLight);
  // 柔和的全局环境补光：低成本的均匀漫射填充，避免 Lambert 植被在树荫下死黑
  const ambientLight = new THREE.AmbientLight(0xa8c0d8, 0.9);
  scene.add(ambientLight);

  scene.fog = new THREE.FogExp2(0xcbc4b1, 0.0041);
  scene.environment = envMaps.get('dawn')!;
  scene.environmentIntensity = PRESET_STATES.dawn.envIntensity;

  const current = cloneState(PRESET_STATES.dawn);
  // baseState 保存「时段插值后的纯净状态」，每帧先复制到 current 再叠加天气，
  // 避免天气倍率在 current 上逐帧累积
  const baseState = cloneState(PRESET_STATES.dawn);
  let preset: TimeOfDay = 'dawn';
  let lastCubePreset: TimeOfDay = 'dawn';
  let transition: { from: SkyState; to: SkyState; t: number; dur: number } | null = null;

  // ---- 天气状态（由主循环每帧调用 setWeather 传入目标值，这里再做一层轻度平滑）----
  const wx = { cloud: 0, rain: 0, fog: 0, dim: 0 };
  const wxTarget = { cloud: 0, rain: 0, fog: 0, dim: 0 };
  const wxTmpColor = new THREE.Color();
  const wxLuma = (c: THREE.Color) => c.r * 0.3 + c.g * 0.59 + c.b * 0.11;

  /** 把天气叠加到时段状态 `s` 上（就地修改 current；所有读取 sky.current 的模块自动跟随） */
  const applyWeatherToState = (s: SkyState) => {
    const cloud = clamp(wx.cloud, 0, 1);
    const rain = clamp(wx.rain, 0, 1);
    const fogW = clamp(wx.fog, 0, 1);
    const d = clamp(wx.dim + rain * 0.08 + fogW * 0.08, 0, 0.92);
    // 1) 阳光：压暗 + 去饱和偏冷
    s.sunIntensity *= 1 - d * 0.62;
    const sl = wxLuma(s.sunColor);
    wxTmpColor.setRGB(sl * 0.86, sl * 0.92, sl * 1.03);
    s.sunColor.lerp(wxTmpColor, clamp(d * 0.42 + cloud * 0.12, 0, 0.62));
    s.sunDiscIntensity *= 1 - d * 0.85;
    // 2) 天光：略降 + 向灰蓝靠
    s.hemiIntensity *= 1 - d * 0.18;
    const hl = wxLuma(s.hemiSky);
    wxTmpColor.setRGB(hl * 0.9, hl * 0.96, hl * 1.05);
    s.hemiSky.lerp(wxTmpColor, clamp(cloud * 0.38 + rain * 0.22 + fogW * 0.12, 0, 0.6));
    // 3) 雾：密度提升（有上限，不遮近景） + 雾色向柔和灰白偏冷混合
    const fogMul = Math.min(1 + fogW * 1.42 + rain * 0.4 + cloud * 0.1, 2.4);
    s.fogDensity = Math.min(s.fogDensity * fogMul, 0.0115);
    const fl = wxLuma(s.fogColor);
    wxTmpColor.setRGB(fl * 0.98 + 0.024, fl * 1.0 + 0.03, fl * 1.04 + 0.04);
    s.fogColor.lerp(wxTmpColor, clamp(fogW * 0.46 + rain * 0.3 + cloud * 0.1, 0, 0.72));
    // 4) 曝光 / 环境反射 / 体积光 / 粒子活跃度
    s.exposure *= 1 + d * 0.05;
    s.envIntensity *= Math.max(0.42, 1 - cloud * 0.24 - rain * 0.12);
    const rayK = 1 - Math.min(0.92, cloud * 0.5 + rain * 0.52 + fogW * 0.6);
    s.godRay *= rayK;
    s.shaftStrength *= rayK;
    s.cloudiness = clamp(s.cloudiness + cloud * 0.3 + rain * 0.2, 0, 1);
    s.mistBrightness *= 1 + rain * 0.15;
    s.pollen *= Math.max(0.2, 1 - rain * 0.55 - cloud * 0.15);
    s.butterfly *= Math.max(0.05, 1 - rain * 0.9 - cloud * 0.15);
    s.firefly *= Math.max(0.2, 1 - rain * 0.7);
  };

  const applyUniforms = (s: SkyState) => {
    sunLight.color.copy(s.sunColor);
    sunLight.intensity = s.sunIntensity;
    hemiLight.color.copy(s.hemiSky);
    hemiLight.groundColor.copy(s.hemiGround);
    hemiLight.intensity = s.hemiIntensity;
    ambientLight.color.copy(s.hemiSky).lerp(s.horizon, 0.35);
    ambientLight.intensity = 0.55 + s.hemiIntensity * 0.85;

    const fog = scene.fog as THREE.FogExp2;
    fog.color.copy(s.fogColor);
    fog.density = s.fogDensity;
    scene.environmentIntensity = s.envIntensity;

    // 天空穹顶天气叠加参数
    const du = skyMat.uniforms;
    const cloud = clamp(wx.cloud, 0, 1);
    const rain = clamp(wx.rain, 0, 1);
    const fogW = clamp(wx.fog, 0, 1);
    du.uOvercast.value = clamp(cloud * 0.82 + rain * 0.32 + fogW * 0.14, 0, 1);
    du.uRain.value = rain;
    du.uFogAmt.value = fogW;
    du.uDim.value = clamp(wx.dim + rain * 0.08 + fogW * 0.08, 0, 0.92);
    // 灰幕颜色取当前（已混入天气的）雾色，保证与 FogExp2 地平线一致
    du.uGrey.value.copy(s.fogColor).lerp(s.horizon, 0.22).multiplyScalar(0.94);
  };
  applyUniforms(current);

  const tmpTarget = new THREE.Vector3(0, 0, -1000);

  const api: SkySystem = {
    sunLight,
    hemiLight,
    skyMesh,
    current,
    preset,
    envIntensity: 1,
    get weather() {
      return { cloudCover: wx.cloud, rain: wx.rain, fog: wx.fog, dim: wx.dim };
    },
    setWeather(w: SkyWeather) {
      wxTarget.cloud = clamp(Number.isFinite(w.cloudCover) ? w.cloudCover : 0, 0, 1);
      wxTarget.rain = clamp(Number.isFinite(w.rain) ? w.rain : 0, 0, 1);
      wxTarget.fog = clamp(Number.isFinite(w.fog) ? w.fog : 0, 0, 1);
      wxTarget.dim = clamp(Number.isFinite(w.dim) ? w.dim : 0, 0, 1);
    },
    setPreset(id: TimeOfDay, instant = false) {
      if (id === preset && !instant) return;
      preset = id;
      api.preset = id;
      scene.environment = envMaps.get(id)!;
      const target = PRESET_STATES[id];
      if (instant) {
        lerpState(baseState, target, target, 1);
        copyState(current, baseState);
        transition = null;
        skyMat.uniforms.tCube.value = cubeMaps.get(id)!.tex;
        lastCubePreset = id;
      } else {
        transition = { from: cloneState(baseState), to: target, t: 0, dur: 2.2 };
      }
    },
    cycle() {
      const i = TIME_ORDER.indexOf(preset);
      const next = TIME_ORDER[(i + 1) % TIME_ORDER.length];
      api.setPreset(next);
      return next;
    },
    update(dt, camera, focus, elapsed) {
      // 天气平滑（env 控制器已做长过渡，这里再以约 0.35s 时间常数滤一下，避免任何突变）
      const wk = 1 - Math.exp(-Math.max(dt, 0) * 2.8);
      wx.cloud += (wxTarget.cloud - wx.cloud) * wk;
      wx.rain += (wxTarget.rain - wx.rain) * wk;
      wx.fog += (wxTarget.fog - wx.fog) * wk;
      wx.dim += (wxTarget.dim - wx.dim) * wk;
      if (transition) {
        transition.t = Math.min(1, transition.t + dt / transition.dur);
        const k = transition.t * transition.t * (3 - 2 * transition.t);
        lerpState(baseState, transition.from, transition.to, k);
        // 过渡中段切换天空立方体贴图（在 lerp 完成 55% 时切换，视觉上更接近目标）
        if (transition.t > 0.55 && lastCubePreset !== preset) {
          skyMat.uniforms.tCube.value = cubeMaps.get(preset)!.tex;
          lastCubePreset = preset;
        }
        if (transition.t >= 1) transition = null;
      }
      // 每帧从纯净时段状态重建 current 后再叠加天气：sunLight / hemi / fog / environment / 体积光全部联动，且无累积
      copyState(current, baseState);
      applyWeatherToState(current);
      skyMat.uniforms.uTime.value = elapsed;
      applyUniforms(current);

      skyMesh.position.set(camera.position.x, 0, camera.position.z);

      // 阴影范围跟随玩家前方
      tmpTarget.copy(focus);
      sunLight.target.position.copy(tmpTarget);
      sunLight.position.copy(tmpTarget).addScaledVector(current.sunDir, 150);
      sunLight.target.updateMatrixWorld();
      sunLight.updateMatrixWorld();
    },
    getSunScreenPos(camera, out) {
      const dir = current.sunDir;
      const p = new THREE.Vector3().copy(camera.position).addScaledVector(dir, 500);
      p.project(camera);
      out.set((p.x * 0.5 + 0.5) * window.innerWidth, (p.y * 0.5 + 0.5) * window.innerHeight);
      const fwd = new THREE.Vector3();
      camera.getWorldDirection(fwd);
      const visible = fwd.dot(dir) > 0.05;
      return { visible, position: out };
    },
  };
  return api;
}
