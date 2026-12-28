import * as THREE from 'three';
import type { TextureSet } from './textures';
import { envUniforms, GLSL_ENV_WIND_UNIFORMS, GLSL_ENV_WIND_FUNCS } from '../world/envUniforms';

/**
 * 共享风场 uniform（保持旧导出以兼容 impostor 等模块）。
 * 主风场已迁移到 `envUniforms`（EnvironmentController 每帧写入），uTime 直接引用它。
 */
export const windUniforms = {
  uTime: envUniforms.uTime,
  uWind: { value: 0.85 },
};

export interface WindOptions {
  /** 主摆动幅度（米，aWind=1 时的位移尺度） */
  amp: number;
  /** 竖直细颤幅度（米） */
  flutter?: number;
  /** 是否叠加沿风向行进的风浪（默认 true） */
  wave?: boolean;
  /** 沿法线的叶片细颤幅度（米） */
  leafShiver?: number;
  /** 摆动频率倍率：阔叶 0.78~0.85、草 1.45~1.5、针叶 1.25~1.3、竹 1.1 */
  stiff?: number;
  /** 次级运动强度 0..1（与主摆独立相位、更高频） */
  secondary?: number;
  /** 草地专用模式：柔软草叶运动（悬臂剖面 / 阵风伏低 / 回弹 / 草尖细颤） */
  grass?: boolean;
  /** 轻量风动（保留字段，兼容旧调用） */
  slim?: boolean;
  /** 玩家靠近推开草丛的响应强度 0..1 */
  playerBend?: number;
  /** 叶片逆光透光强度（0 关闭） */
  translucency?: number;
  /** 树冠内部 / 下部明暗层次强度 0..1 */
  innerShade?: number;
  /** 雨天湿润压暗强度 0..1 */
  wet?: number;
  /** 是否为叶片材质（启用透光 / 冠层明暗片元注入） */
  leaf?: boolean;
  /** 树皮色斑强度（Standard / Lambert 树干材质） */
  barkMottle?: number;
  /** 树皮 / 根部苔藓覆盖强度 0..1 */
  moss?: number;
  /** 几何体是否带有每顶点 aGust / aFlex 独立运动参数（草 / 草毯 / 花 / 蕨 / 灌木 / 芦苇） */
  varied?: boolean;
  /** 柔叶类型：0 通用（芦苇等）、1 野花（花头延迟）、2 蕨类（叶尖颤动）、3 灌木（多枝条方向差异） */
  bladeKind?: number;
  /** 低成本风场（远景 / LOD1 稀疏草毯）：单波 + 无噪声 / 无局地阵风 */
  cheap?: boolean;
}

/** 生成与材质参数一一对应的程序缓存键（所有烘焙进 GLSL 的数值都必须纳入） */
function windKey(opts: Required<WindOptions>, type: string): string {
  return [
    'wind4',
    type,
    opts.amp.toFixed(3),
    opts.flutter.toFixed(3),
    opts.wave ? 1 : 0,
    opts.leafShiver.toFixed(3),
    (opts.stiff ?? 1).toFixed(3),
    (opts.secondary ?? 0.6).toFixed(3),
    opts.grass ? 1 : 0,
    opts.slim ? 1 : 0,
    (opts.playerBend ?? 0).toFixed(3),
    (opts.translucency ?? 0).toFixed(3),
    (opts.innerShade ?? 0).toFixed(3),
    (opts.wet ?? 0).toFixed(3),
    opts.leaf ? 1 : 0,
    (opts.barkMottle ?? 0).toFixed(3),
    (opts.moss ?? 0).toFixed(3),
    opts.varied ? 1 : 0,
    (opts.bladeKind ?? 0).toFixed(1),
    opts.cheap ? 1 : 0,
  ].join('-');
}

/**
 * 植物顶点风动 GLSL（按材质烘焙常量，全部使用统一 envUniforms 3D 风场）：
 *   - envWaveField：3 组不同方向 / 波长 / 速度的行进波 + 噪声相位扭曲 + 斑块包络（不规则风浪）
 *   - envLocalGust：最多 3 条沿方向传播的局地阵风前沿（渐变起、峰值、拖尾恢复 + 恢复区包络）
 *   - envGrassMotion：草叶柔软弯曲（根部固定 / 悬臂剖面 / 整体倾斜 / 双频风波 / 阵风伏低与回弹 / 草尖细颤）
 *   - envPlantMotion：树冠 / 叶卡 / 藤 / 蕨 / 花 / 灌木通用风动（可叠加 aGust/aFlex 每叶片独立参数）
 */
function buildWindGLSL(o: Required<WindOptions>): string {
  const amp = o.amp.toFixed(4);
  const flutter = (o.wave ? o.flutter : 0).toFixed(4);
  const shiver = o.leafShiver.toFixed(4);
  const stiff = (o.stiff ?? 1).toFixed(3);
  const secK = (o.secondary ?? 0.6).toFixed(3);
  const grassK = o.grass ? 1 : 0;
  const waveK = o.wave ? '1.0' : '0.0';
  const pushK = o.playerBend.toFixed(3);
  const varied = o.varied;
  const kindK = o.bladeKind ?? 0;
  const cheap = o.cheap;
  const attrDecl = varied ? 'attribute vec4 aGust;\nattribute vec4 aFlex;' : '';
  return /* glsl */ `
uniform vec3 uPlayerPos;
uniform vec3 uPlayerBend;
attribute float aWind;
${attrDecl}
${GLSL_ENV_WIND_FUNCS}

// 读取每片叶 / 每根枝条的独立参数（相位 / 频率 / 幅度 / 高度 / 初始倾斜 / 响应速度 / 恢复速度）。
// 草叶（aGust 必定烘焙）直接读取；柔叶（花 / 蕨 / 灌木 / 芦苇）带 aGust.w>0 判断与位置哈希回退；乔木用位置哈希默认参数。
void envBladeParams(vec3 wp, out float phase, out float freq, out float ampK, out float height, out float lean0, out float resp, out float recov) {
  ${
    varied && grassK > 0
      ? `phase = aGust.x; freq = aGust.y; ampK = aGust.z; height = aGust.w;
  lean0 = aFlex.x; resp = aFlex.y; recov = aFlex.z;`
      : varied
        ? `float dh = fract(dot(wp.xz, vec2(0.0713, 0.0579)) + wp.y * 0.137);
  phase = dh; freq = 1.0; ampK = 1.0; height = 0.55; lean0 = 0.0; resp = 1.0; recov = 1.0;
  {
    float hasV = step(0.0001, aGust.w);
    phase = mix(phase, aGust.x, hasV);
    freq = mix(freq, aGust.y, hasV);
    ampK = mix(ampK, aGust.z, hasV);
    height = mix(height, aGust.w, hasV);
    lean0 = mix(lean0, aFlex.x, hasV);
    resp = mix(resp, aFlex.y, hasV);
    recov = mix(recov, aFlex.z, hasV);
  }`
        : `float dh = fract(dot(wp.xz, vec2(0.0713, 0.0579)) + wp.y * 0.137);
  phase = dh; freq = 1.0; ampK = 1.0; height = 0.55; lean0 = 0.0; resp = 1.0; recov = 1.0;`
  }
}
${
  grassK > 0
    ? `
// 草地专用：柔软草叶运动。根部固定 → 悬臂式弯曲剖面；整体倾斜 + 双频中尺度风波 + 局地阵风伏低 + 过境回弹 + 草尖细颤
vec3 envGrassMotion(vec3 wp, float wIn) {
  float w = clamp(wIn, 0.0, 1.5);
  if (w <= 0.001) return vec3(0.0);
  float phase, freq, ampK, H, lean0, resp, recov;
  envBladeParams(wp, phase, freq, ampK, H, lean0, resp, recov);
  float ph = phase * 6.2831853;
  // 每片草在自身附近（略有偏移）采样风场：同一丛内相邻草叶也不会同步
  vec2 sw = wp.xz + vec2(cos(ph), sin(ph)) * 0.17;
  float reg = envRegionWind(sw);
  float field;
  vec4 lg = vec4(0.0);
  float farK = ${cheap ? '1.0' : '0.0'};
  ${cheap ? `{
    float wf = 0.5 + 0.5 * sin(envWavePhase(sw));
    field = 0.5 + 0.55 * wf * wf;
  }` : `{
    float dCam = distance(wp, cameraPosition);
    // 近景（< 42m）完整风场（多尺度风波 + 局地阵风）；中远景退化为单波相位，降低顶点开销
    if (dCam < 42.0) {
      field = envWaveField(sw);
      lg = envLocalGust(sw) * smoothstep(42.0, 26.0, dCam);
    } else {
      farK = 1.0;
      float wf = 0.5 + 0.5 * sin(envWavePhase(sw));
      field = 0.5 + 0.55 * wf * wf;
    }
  }`}
  float power = (uWindBase * 0.55 + (0.22 + uWindBase * 0.62) * field + uWindGust * (0.25 + 0.75 * field) * 0.9 + 0.05) * uWindSway * reg;
  float ts = uTime * (0.86 + 0.34 * freq);
  float lag = (1.0 - resp) * 1.5;
  vec2 wd = uWindDir;
  vec2 side = vec2(-wd.y, wd.x);
  // 初始姿态倾斜：每片草朝自己的随机方向微倾
  float leanAng = lean0 * 6.2831853 + ph * 0.37;
  vec2 leanVec = vec2(cos(leanAng), sin(leanAng)) * (lean0 * 0.5);
  // 中尺度风波：双频（近景）/ 单频（中远景）+ 每片草独立相位 / 频率，相位随响应速度滞后（柔软滞后感）
  float a1 = ph + dot(sw, vec2(0.63, 0.47)) * 1.15;
  float sway1 = sin(ts * 0.97 + a1 - lag * 0.8);
  float sway2 = 0.0;
  if (farK < 0.5) {
    float a2 = ph * 1.7 + dot(sw, vec2(-0.41, 0.72)) * 2.1 + 1.9;
    sway2 = sin(ts * 1.72 + a2 - lag * 1.2);
  }
  float waveSway = sway1 * 0.62 + sway2 * 0.38 * (0.35 + 0.65 * field);
  // 局地阵风：前沿经过时弯曲；经过后（lg.w 恢复区）按每片草的恢复速度做阻尼回摆，逐渐恢复原位
  float gustBend = (lg.z * 1.42 + uWindGust * field * 0.5) * (0.76 + 0.24 * resp);
  float recOsc = 0.0;
  if (lg.w > 0.002) recOsc = sin(uTime * (2.5 + 2.1 * recov) + ph * 7.0) * lg.w * (0.55 + 0.55 * recov);
  // 草尖高频细颤（越靠草尖越明显）
  float tipW = w * w;
  float flutterV = sin(ts * 5.6 + ph * 4.1 + wp.x * 2.9 + wp.z * 1.7) * (0.3 + 0.7 * field) * (0.45 + 1.1 * tipW);
  vec2 disp = wd * ((power * 0.5 + 0.1) * (0.5 + lean0 * 0.25)
            + waveSway * (0.16 + 0.55 * power) * 0.62
            + recOsc * (0.06 + 0.3 * gustBend))
            + leanVec * 0.45
            + side * (flutterV * (0.1 + 0.19 * power) + waveSway * (0.28 + 0.16 * power) * 0.22)
            + lg.xy * gustBend;
  disp *= ampK * ${amp};
  // 悬臂式柔软弯曲剖面：根部 0 → 中下部缓 → 中上部明显 → 草尖最大
  float prof = w * (0.5 + 0.5 * w);
  vec2 bendXZ = disp * prof;
  vec3 outD = vec3(bendXZ.x, 0.0, bendXZ.y);
  // 竖直细颤复用 flutterV（不再额外计算一次 sin）
  outD.y += flutterV * ${flutter} * w * 0.45;
  // 强风伏低：水平弯曲越大草尖越低（近似保持叶长），根部固定且不穿过地面
  float d2 = dot(bendXZ, bendXZ);
  float drop = min(d2 / (2.0 * max(H, 0.16) * 1.35), H * 0.72 * w);
  outD.y -= drop;
  return outD;
}
`
    : ''
}
// 通用植物风动（树冠 / 叶卡 / 藤 / 芭蕉 / 竹 / 蕨 / 花 / 灌木 / 树干）：统一风场 + 每叶片独立参数 + 局地阵风 + 噪声斑块
vec3 envPlantMotion(vec3 wp, float wIn, vec3 nrm) {
  float w = clamp(wIn, 0.0, 1.5);
  if (w <= 0.001) return vec3(0.0);
  float phase, freq, ampK, H, lean0, resp, recov;
  envBladeParams(wp, phase, freq, ampK, H, lean0, resp, recov);
  float ph = phase * 6.2831853;
  vec2 sw = wp.xz + vec2(cos(ph), sin(ph)) * 0.12;
  float reg = envRegionWind(sw);
  // 柔叶（花 / 蕨 / 灌木 / 芦苇）使用双波 + 局地阵风；乔木 / 藤 / 芭蕉 / 竹 / 树皮使用单波 + 斑块（uWindGust 已含局地阵风分量），降低顶点开销
  float field = ${varied ? 'envWaveField(sw)' : 'envWaveField1(sw)'};
  vec4 lg = vec4(0.0);
  ${varied ? 'if (distance(wp, cameraPosition) < 52.0) lg = envLocalGust(sw);' : ''}
  float power = (uWindBase * 0.5 + field * (0.25 + uWindBase * 0.55) + uWindGust * (0.25 + 0.75 * field) * 0.95 + 0.08) * uWindSway * reg;
  float ts = uTime * ${stiff} * (0.82 + 0.3 * freq);
  float lag = (1.0 - resp) * 1.8;
  // 主摆 + 斑块涌浪 + 次级侧摆（独立相位 / 更高频 / 带响应滞后）
  float s1 = sin(ts * 1.12 + dot(sw, vec2(0.173, 0.137)) * 1.9 + ph * 1.5 + 0.55 * sin(ts * 0.31 + ph * 2.0));
  float sec = sin(ts * 2.9 + dot(sw, vec2(0.61, 0.47)) * 2.9 + ph * 2.3 + s1 * 0.6 - lag * 1.1);
  vec2 wd = uWindDir;
  vec2 side = vec2(-wd.y, wd.x);
  float bend = (s1 * 0.56 * ${waveK} + (field * ${waveK} + field * uWindGust * 1.8) + 0.22 * uWindBase) * (0.22 + power) * 1.08;
  float sideK = sec * ${secK} * (0.25 + power) * 0.62;
  ${kindK === 2 ? '// 蕨类：叶尖额外高频颤动（不同羽叶相位由 aGust.x 区分）\n  bend += sin(ts * 4.6 + ph * 3.1 + sw.x * 2.2) * 0.16 * (0.3 + power) * w;' : ''}
  ${kindK === 1 ? '// 野花：花头响应较慢（aFlex.y 更小），附加滞后摆动形成延迟与回弹\n  bend += sin(ts * 1.45 + ph * 2.2 - lag * 1.6) * 0.18 * resp * (0.35 + power);' : ''}
  ${kindK === 3 ? '// 灌木：多枝条方向差异（次级侧摆更强）\n  sideK = sideK * 1.45 + sin(ts * 2.1 + ph * 4.3 + 1.1) * 0.132 * (0.3 + power);' : ''}
  vec2 disp = (wd * bend + side * sideK + lg.xy * 0.95) * (${amp} * ampK * w);
  vec3 outD = vec3(disp.x, 0.0, disp.y);
  // 竖直细颤复用次级摆动相位（不额外计算 sin）
  outD.y += sec * ${flutter} * w * (0.35 + 0.65 * clamp(power, 0.0, 1.2));
  outD += nrm * (sin(uTime * 7.4 + ph * 9.0 + wp.y * 3.3) * ${shiver} * w);
  return outD;
}
// 玩家推草：只在玩家周围约 1.75m 的局部范围内生效（先用距离平方快速剔除），草越高倾斜越大
vec3 envPlayerPush(vec3 wp, float wIn) {
  if (${pushK} <= 0.0) return vec3(0.0);
  vec2 d = wp.xz - uPlayerPos.xz;
  float d2 = dot(d, d);
  if (d2 > 3.1) return vec3(0.0);
  float dist = sqrt(d2);
  float k = smoothstep(1.75, 0.12, dist) * clamp(uPlayerBend.y * 1.4, 0.0, 1.25) * ${pushK};
  if (k <= 0.0005) return vec3(0.0);
  float w = clamp(wIn, 0.0, 1.5);
  vec2 pdir = normalize(uPlayerBend.xz + vec2(1e-4, 0.0));
  vec2 radial = d / max(dist, 0.18);
  vec2 push = normalize(pdir * 0.8 + radial * 0.5 + vec2(1e-4, 0.0));
  float amt = k * w * (0.45 + 0.55 * w) * 0.62;
  return vec3(push.x * amt, -amt * 0.2 * w, push.y * amt);
}
`;
}

/**
 * 给任意内置材质注入统一风场动态（顶点）与按需的片元增强：
 *   - 叶片材质（leaf）：透光 + 冠层内部明暗 + 湿润；需要世界法线（多一个 varying / normalize）
 *   - 简单湿润（leaf=false 且 wet>0，如草、花、芦苇、竹）：片元只乘一个湿润系数，不计算法线 / 透光
 *   - 树干材质（barkMottle/moss）：色斑、苔藓、湿润与粗糙度变化
 * 几何体通过 `aWind` 顶点属性控制每个顶点的受风权重（0=根部/不动，1=完全受风）。
 */
export function applyWind<T extends THREE.Material>(material: T, opts: WindOptions): T {
  const o: Required<WindOptions> = {
    amp: opts.amp,
    flutter: opts.flutter ?? 0.02,
    wave: opts.wave ?? true,
    leafShiver: opts.leafShiver ?? 0,
    stiff: opts.stiff ?? 1,
    secondary: opts.secondary ?? 0.6,
    grass: opts.grass ?? false,
    slim: opts.slim ?? false,
    playerBend: opts.playerBend ?? 0,
    translucency: opts.translucency ?? 0,
    innerShade: opts.innerShade ?? 0,
    wet: opts.wet ?? 0,
    leaf: opts.leaf ?? false,
    barkMottle: opts.barkMottle ?? 0,
    moss: opts.moss ?? 0,
    varied: opts.varied ?? false,
    bladeKind: opts.bladeKind ?? 0,
    cheap: opts.cheap ?? false,
  };
  const anyMat = material as unknown as { isMeshStandardMaterial?: boolean; isMeshLambertMaterial?: boolean };
  const isStandard = anyMat.isMeshStandardMaterial === true;
  const isLambert = anyMat.isMeshLambertMaterial === true;
  const wantLeafFrag = isLambert && o.leaf && (o.translucency > 0 || o.innerShade > 0);
  const wantSimpleWet = isLambert && !wantLeafFrag && o.wet > 0;
  const wantBarkFrag = !wantLeafFrag && !wantSimpleWet && (o.barkMottle > 0 || o.moss > 0 || o.wet > 0) && (isStandard || isLambert) && !o.leaf;
  // 性能：叶片不再逐顶点变换 / 归一化世界法线（法线微颤直接用局部 objectNormal，幅度仅 2~4cm；
  // 冠层明暗改用 aWind 高度权重），只有树皮苔藓片元需要世界法线
  const needNrm = wantBarkFrag;
  const needWPos = wantLeafFrag || wantBarkFrag;
  const key = windKey(o, material.type);
  material.customProgramCacheKey = () => key;
  material.onBeforeCompile = (shader) => {
    // ---- 绑定共享 uniform（引用同一对象，由 EnvironmentController 每帧更新）----
    shader.uniforms.uTime = envUniforms.uTime;
    shader.uniforms.uWindDir = envUniforms.uWindDir;
    shader.uniforms.uWindStrength = envUniforms.uWindStrength;
    shader.uniforms.uWindBase = envUniforms.uWindBase;
    shader.uniforms.uWindGust = envUniforms.uWindGust;
    shader.uniforms.uWindWave = envUniforms.uWindWave;
    shader.uniforms.uWindWaveLen = envUniforms.uWindWaveLen;
    shader.uniforms.uWindSway = envUniforms.uWindSway;
    shader.uniforms.uWindRegionTex = envUniforms.uWindRegionTex;
    shader.uniforms.uWindRegionMin = envUniforms.uWindRegionMin;
    shader.uniforms.uWindRegionInvSize = envUniforms.uWindRegionInvSize;
    shader.uniforms.uGustA = envUniforms.uGustA;
    shader.uniforms.uGustB = envUniforms.uGustB;
    shader.uniforms.uGustCount = envUniforms.uGustCount;
    if (o.wet > 0) shader.uniforms.uWetness = envUniforms.uWetness;
    if (o.playerBend > 0) {
      shader.uniforms.uPlayerPos = envUniforms.uPlayerPos;
      shader.uniforms.uPlayerBend = envUniforms.uPlayerBend;
    }
    if (wantLeafFrag && o.translucency > 0) {
      shader.uniforms.uLeafSunDir = coniferLightUniforms.uSunDir;
      shader.uniforms.uLeafSunColor = coniferLightUniforms.uSunColor;
    }

    // ---- 顶点着色器：统一风场位移 ----
    const varyDecl = needWPos
      ? `varying vec3 vEnvWPos;${needNrm ? '\nvarying vec3 vEnvNrmW;' : ''}\nvarying float vEnvWindW;`
      : '';
    const nrmCode = needNrm
      ? `vec3 envNrm = objectNormal;
          #ifdef USE_INSTANCING
            envNrm = mat3(instanceMatrix) * envNrm;
          #endif
          envNrm = normalize(mat3(modelMatrix) * envNrm);`
      : '';
    const assignVary = [];
    if (needWPos) assignVary.push('vEnvWPos = envWp0 + envMotion;');
    if (needNrm) assignVary.push('vEnvNrmW = envNrm;');
    if (needWPos) assignVary.push('vEnvWindW = aWind;');
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
${GLSL_ENV_WIND_UNIFORMS}
${varyDecl}
${buildWindGLSL(o)}`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        {
          vec3 envWp0 = transformed;
          #ifdef USE_INSTANCING
            envWp0 = (instanceMatrix * vec4(transformed, 1.0)).xyz;
          #endif
          envWp0 = (modelMatrix * vec4(envWp0, 1.0)).xyz;
          ${nrmCode}
          vec3 envMotion = ${o.grass ? 'envGrassMotion(envWp0, aWind)' : `envPlantMotion(envWp0, aWind, ${needNrm ? 'envNrm' : 'objectNormal'})`}${o.playerBend > 0 ? ' + envPlayerPush(envWp0, aWind)' : ''};
          transformed += envMotion;
          ${assignVary.join(' ')}
        }`,
      );

    // ---- 片元着色器（按材质类型按需注入，避免给大宗草花增加无谓开销）----
    if (wantLeafFrag) {
      const trans = o.translucency.toFixed(3);
      const inner = o.innerShade.toFixed(3);
      const wetK = o.wet.toFixed(3);
      const sunDecl =
        o.translucency > 0
          ? /* glsl */ `
uniform vec3 uLeafSunDir;
uniform vec3 uLeafSunColor;`
          : '';
      const transCode =
        o.translucency > 0
          ? /* glsl */ `
        {
          // 逆光透光：视线朝向太阳看叶片时，叶片呈现暖色半透明增亮（用乘法 / inversesqrt 代替 pow 与 normalize）
          vec3 envV = cameraPosition - vEnvWPos;
          float envInv = inversesqrt(dot(envV, envV) + 1e-4);
          float envBack = max(dot(envV, uLeafSunDir) * -envInv, 0.0);
          float envTrans = envBack * envBack * envBack * 0.62 + 0.06;
          vec3 envLeafTint = mix(diffuseColor.rgb * 1.35, diffuseColor.rgb * vec3(1.25, 1.35, 0.62), 0.45);
          outgoingLight += (envLeafTint + outgoingLight * 0.3) * uLeafSunColor * (envTrans * ${trans});
        }`
          : '';
      const innerCode =
        o.innerShade > 0
          ? /* glsl */ `
        // 树冠内部 / 下部明暗层次：外层（aWind 大）更亮，内层与下部更暗（不需要世界法线 varying）
        outgoingLight *= mix(1.0, 0.72, ${inner} * (1.0 - smoothstep(0.22, 0.92, vEnvWindW)));`
          : '';
      const wetCode = o.wet > 0 ? `outgoingLight *= 1.0 - ${wetK} * uWetness;` : '';
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `#include <common>
${o.wet > 0 ? 'uniform float uWetness;' : ''}${sunDecl}
varying vec3 vEnvWPos;
varying float vEnvWindW;`,
        )
        .replace(
          '#include <opaque_fragment>',
          /* glsl */ `{${innerCode}
        ${wetCode}
      }${transCode}
      #include <opaque_fragment>`,
        );
    } else if (wantSimpleWet) {
      // 草、花、芦苇、竹等大宗植被：只在漫反射色上乘湿润压暗（无 varying / 无 normalize / 无透光）
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nuniform float uWetness;`)
        .replace('#include <color_fragment>', `#include <color_fragment>\n        diffuseColor.rgb *= 1.0 - ${o.wet.toFixed(3)} * uWetness;`);
    } else if (wantBarkFrag) {
      const mottle = o.barkMottle.toFixed(3);
      const mossK = o.moss.toFixed(3);
      const wetK = o.wet.toFixed(3);
      const mossCode = /* glsl */ `
        float envBarkMoss = 0.0;
        {
          // 树皮色斑 / 苔藓：按世界位置与原法线做低频分布（根部与朝上/背阴面更易长苔）
          vec3 p = vEnvWPos;
          float bn = fract(sin(dot(floor(p.xz * 1.45 + p.y * 0.37), vec2(12.9898, 78.233))) * 43758.5453);
          float bn2 = sin(p.x * 0.9 + p.y * 1.7) * 0.5 + 0.5;
          float mval = bn * 0.62 + bn2 * 0.38;
          float baseFade = 1.0 - smoothstep(0.08, 0.42, vEnvWindW);
          float moss = smoothstep(0.5, 0.86, mval * 0.7 + baseFade * 0.42 + clamp(vEnvNrmW.y, -0.2, 1.0) * 0.12) * ${mossK};
          diffuseColor.rgb *= mix(1.0, 0.74 + 0.4 * mval, ${mottle});
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.5, 0.78, 0.36) + vec3(0.012, 0.032, 0.008), moss);
          diffuseColor.rgb *= 1.0 - ${wetK} * uWetness;
          envBarkMoss = moss;
        }`;
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `#include <common>
uniform float uWetness;
varying vec3 vEnvWPos;
varying vec3 vEnvNrmW;
varying float vEnvWindW;`,
        )
        .replace('#include <color_fragment>', `#include <color_fragment>\n${mossCode}`);
      if (isStandard) {
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `#include <roughnessmap_fragment>
          roughnessFactor = clamp(roughnessFactor + (envBarkMoss - 0.3) * 0.16 - uWetness * 0.1, 0.32, 1.0);`,
        );
      }
    }
  };
  material.needsUpdate = true;
  return material;
}

/**
 * 针叶树冠专用轻量着色器（自管光照与风动 + 统一风场 + 透光 + 内部明暗 + 湿润）。
 */
export const coniferLightUniforms = {
  uSunDir: { value: new THREE.Vector3(0.4, 0.3, -0.8) },
  uSunColor: { value: new THREE.Color(1, 0.85, 0.7) },
  uHemiSky: { value: new THREE.Color(0.5, 0.65, 0.8) },
  uHemiGround: { value: new THREE.Color(0.2, 0.17, 0.12) },
  uHemiIntensity: { value: 0.4 },
  uFogColor: { value: new THREE.Color(0.7, 0.7, 0.7) },
  uFogDensity: { value: 0.0025 },
  uCamPos: { value: new THREE.Vector3() },
};

const coniferVertex = /* glsl */ `
uniform float uWindAmp;
uniform float uWindFlutter;
uniform vec3 uWindParams; // x=stiff, y=secondary, z=shiver
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vTint;
varying vec3 vWorldPos;
varying float vWindW;
${GLSL_ENV_WIND_UNIFORMS}
attribute float aWind;
${GLSL_ENV_WIND_FUNCS}

// 针叶树冠风动（轻量版，与阔叶共用同一 3D 风场：多尺度风波 + 局地阵风 + 斑块噪声，但更硬挺、频率略高）
vec3 envConiferMotion(vec3 wp, float wIn, vec3 nrm) {
  float w = clamp(wIn, 0.0, 1.5);
  if (w <= 0.001) return vec3(0.0);
  float reg = envRegionWind(wp.xz);
  float field = envWaveField1(wp.xz);
  vec4 lg = vec4(0.0);
  float power = (uWindBase * 0.5 + field * (0.25 + uWindBase * 0.55) + uWindGust * (0.25 + 0.75 * field) * 0.95 + 0.08) * uWindSway * reg;
  float ts = uTime * uWindParams.x;
  float ph = dot(wp.xz, vec2(0.173, 0.137));
  float ph2 = dot(wp.xz, vec2(0.61, 0.47));
  float cell = fract(37.0 * dot(floor(wp.xz * 0.85), vec2(0.1031, 0.0973)));
  float s1 = sin(ts * 1.12 + ph * 1.9 + cell * 2.4);
  float bend = (s1 * 0.5 + (field + field * uWindGust * 1.6) + 0.2 * uWindBase) * (0.2 + power) * 0.95;
  float sec = sin(ts * 2.9 + ph2 * 2.9 + cell * 3.1 + s1 * 0.6);
  vec2 wd = uWindDir;
  vec2 side = vec2(-wd.y, wd.x);
  vec2 disp = wd * bend + side * (sec * uWindParams.y * (0.25 + power) * 0.62) + lg.xy * 0.95;
  vec3 outD = vec3(disp.x, 0.0, disp.y) * (uWindAmp * w);
  outD.y += sec * uWindFlutter * w * (0.35 + 0.65 * clamp(power, 0.0, 1.2));
  outD += nrm * (sin(uTime * 7.4 + ph * 9.0 + wp.y * 3.3 + cell * 6.0) * uWindParams.z * w);
  return outD;
}

void main() {
  vUv = uv;
  vec3 transformed = position;
  vec3 envWp0 = transformed;
  #ifdef USE_INSTANCING
    envWp0 = (instanceMatrix * vec4(transformed, 1.0)).xyz;
  #endif
  envWp0 = (modelMatrix * vec4(envWp0, 1.0)).xyz;
  transformed += envConiferMotion(envWp0, aWind, normal);

  vTint = vec3(1.0);
  #ifdef USE_COLOR
    vTint *= color;
  #endif
  #ifdef USE_INSTANCING_COLOR
    vTint *= instanceColor;
  #endif

  vec4 localPos = vec4(transformed, 1.0);
  vec3 nrm = normal;
  #ifdef USE_INSTANCING
    localPos = instanceMatrix * localPos;
    nrm = mat3(instanceMatrix) * nrm;
  #endif
  vec4 wp = modelMatrix * localPos;
  vNormalW = normalize(mat3(modelMatrix) * nrm);
  vWorldPos = wp.xyz;
  vWindW = aWind;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`;

const coniferFragment = /* glsl */ `
uniform sampler2D uMap;
uniform float uFade;
uniform vec3 uColor;
uniform float uAlphaTest;
uniform vec3 uLeafShade; // x=translucency, y=innerShade, z=wet
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uHemiSky;
uniform vec3 uHemiGround;
uniform float uHemiIntensity;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uCamPos;
uniform float uWetness;
varying vec2 vUv;
varying vec3 vNormalW;
varying vec3 vTint;
varying vec3 vWorldPos;
varying float vWindW;
void main() {
  if (uFade < 0.999) {
    float fadeHash = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453);
    if (fadeHash > uFade) discard;
  }
  vec4 tex = texture2D(uMap, vUv);
  if (tex.a < uAlphaTest) discard;
  vec3 n = normalize(vNormalW);
  if (!gl_FrontFacing) n = -n;
  float ndl = max(dot(n, normalize(uSunDir)), 0.0);
  vec3 hemi = mix(uHemiGround, uHemiSky, n.y * 0.5 + 0.5) * uHemiIntensity;
  vec3 albedo = tex.rgb * uColor * vTint;
  // 冠层内部明暗：内层（aWind 小）与朝下的针叶更暗，外层与顶部更亮
  float inner = mix(1.0, 0.58, uLeafShade.y * (1.0 - smoothstep(0.2, 0.9, vWindW)));
  float upK = mix(1.0, 0.8 + 0.28 * clamp(n.y * 0.5 + 0.5, 0.0, 1.0), uLeafShade.y);
  vec3 col = albedo * (hemi + uSunColor * (0.12 + 0.88 * ndl)) * inner * upK;
  // 逆光透光：背光看针叶呈现暖黄绿色半透明增亮
  vec3 vdir = normalize(uCamPos - vWorldPos);
  float back = max(dot(-vdir, normalize(uSunDir)), 0.0);
  float fwd = max(dot(vdir, normalize(uSunDir)), 0.0);
  float trans = back * back * back * 0.66 + fwd * fwd * 0.18 + 0.06;
  col += albedo * uSunColor * (trans * uLeafShade.x) * vec3(1.05, 1.18, 0.62);
  // 雨天湿润压暗
  col *= 1.0 - uLeafShade.z * uWetness;
  float d = length(uCamPos - vWorldPos);
  float fogF = clamp(1.0 - exp(-uFogDensity * uFogDensity * d * d), 0.0, 1.0);
  col = mix(col, uFogColor, fogF);
  gl_FragColor = vec4(col, 1.0);
}
`;

interface ConiferOpts extends WindOptions {
  alphaTest?: number;
}

function coniferMaterial(map: THREE.Texture, color: number, opts: ConiferOpts): THREE.ShaderMaterial {
  const stiff = opts.stiff ?? 1.25;
  const secondary = opts.secondary ?? 0.55;
  const shiver = opts.leafShiver ?? 0.02;
  const translucency = opts.translucency ?? 0.24;
  const innerShade = opts.innerShade ?? 0.5;
  const wet = opts.wet ?? 0.12;
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: map },
      uColor: { value: new THREE.Color(color) },
      uAlphaTest: { value: opts.alphaTest ?? 0.36 },
      uFade: { value: 1 },
      // 统一风场
      uTime: envUniforms.uTime,
      uWindDir: envUniforms.uWindDir,
      uWindStrength: envUniforms.uWindStrength,
      uWindBase: envUniforms.uWindBase,
      uWindGust: envUniforms.uWindGust,
      uWindWave: envUniforms.uWindWave,
      uWindWaveLen: envUniforms.uWindWaveLen,
      uWindSway: envUniforms.uWindSway,
      uWindRegionTex: envUniforms.uWindRegionTex,
      uWindRegionMin: envUniforms.uWindRegionMin,
      uWindRegionInvSize: envUniforms.uWindRegionInvSize,
      uGustA: envUniforms.uGustA,
      uGustB: envUniforms.uGustB,
      uGustCount: envUniforms.uGustCount,
      uWetness: envUniforms.uWetness,
      uWindAmp: { value: opts.amp },
      uWindFlutter: { value: opts.wave === false ? 0 : opts.flutter ?? 0.025 },
      uWindParams: { value: new THREE.Vector3(stiff, secondary, shiver) },
      uLeafShade: { value: new THREE.Vector3(translucency, innerShade, wet) },
      uSunDir: coniferLightUniforms.uSunDir,
      uSunColor: coniferLightUniforms.uSunColor,
      uHemiSky: coniferLightUniforms.uHemiSky,
      uHemiGround: coniferLightUniforms.uHemiGround,
      uHemiIntensity: coniferLightUniforms.uHemiIntensity,
      uFogColor: coniferLightUniforms.uFogColor,
      uFogDensity: coniferLightUniforms.uFogDensity,
      uCamPos: coniferLightUniforms.uCamPos,
    },
    vertexShader: coniferVertex,
    fragmentShader: coniferFragment,
    side: THREE.DoubleSide,
    vertexColors: true,
    fog: false,
    transparent: false,
    depthWrite: true,
    depthTest: true,
  });
  mat.customProgramCacheKey = () => `conifer-v2-${opts.amp}-${opts.alphaTest ?? 0.36}-${stiff}-${secondary}-${shiver}-${translucency}-${innerShade}-${wet}`;
  return mat;
}

/** 预计算的地表材质 uniform 与注入逻辑在 Terrain 中实现，这里构建植物材质 */
export interface PlantMaterials {
  bark: THREE.MeshStandardMaterial;
  barkFar: THREE.MeshLambertMaterial;
  barkAncient: THREE.MeshStandardMaterial;
  barkPale: THREE.MeshStandardMaterial;
  oakLeaf: THREE.MeshLambertMaterial;
  mapleLeaf: THREE.MeshLambertMaterial;
  broadLeaf: THREE.MeshLambertMaterial;
  pineLeaf: THREE.ShaderMaterial;
  firLeaf: THREE.ShaderMaterial;
  fern: THREE.MeshLambertMaterial;
  creeper: THREE.MeshLambertMaterial;
  bushLeaf: THREE.MeshLambertMaterial;
  banana: THREE.MeshLambertMaterial;
  grass: THREE.MeshLambertMaterial;
  flower: THREE.MeshLambertMaterial;
  bamboo: THREE.MeshLambertMaterial;
  bambooLeaf: THREE.MeshLambertMaterial;
  reeds: THREE.MeshLambertMaterial;
  grassCard: THREE.MeshLambertMaterial;
  /** LOD1 稀疏草毯专用的低成本风场材质（单波 + 无局地阵风） */
  grassCardFar: THREE.MeshLambertMaterial;
  lod2: THREE.MeshLambertMaterial;
}

function foliageMaterial(
  map: THREE.Texture,
  color: number,
  opts: WindOptions & { alphaTest?: number; vertexColors?: boolean; side?: THREE.Side },
): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({
    map,
    color,
    alphaTest: opts.alphaTest ?? 0.36,
    side: opts.side ?? THREE.DoubleSide,
    vertexColors: opts.vertexColors ?? true,
  });
  applyWind(m, { leaf: true, ...opts });
  return m;
}

export function createPlantMaterials(tex: TextureSet): PlantMaterials {
  // ---- 树皮：近景 PBR + 轻微弹性摆动（aWind 由树干 / 枝条按高度赋予）+ 色斑 / 苔藓 / 湿润 ----
  const barkBase: WindOptions = {
    amp: 0.52,
    flutter: 0,
    leafShiver: 0,
    wave: true,
    stiff: 0.72,
    secondary: 0.24,
    playerBend: 0,
    translucency: 0,
    innerShade: 0,
    wet: 0.16,
    leaf: false,
    barkMottle: 0.4,
    moss: 0.42,
  };
  const makeBark = (tint: number, roughness: number, moss: number) => {
    const b = new THREE.MeshStandardMaterial({
      map: tex.barkMap,
      bumpMap: tex.barkBump,
      bumpScale: 1.6,
      color: tint,
      roughness,
      metalness: 0.0,
      envMapIntensity: 0.26,
      vertexColors: true,
    });
    applyWind(b, { ...barkBase, moss });
    return b;
  };
  const bark = makeBark(0xffffff, 0.96, 0.42);
  const barkAncient = makeBark(0xc9c0a8, 0.97, 0.55);
  const barkPale = makeBark(0xd9d2c0, 0.95, 0.34);
  // 远景 / 中景树干：Lambert（同样接收风动、色斑、苔藓与湿润）
  const barkFar = new THREE.MeshLambertMaterial({
    map: tex.barkMap,
    color: 0xffffff,
    vertexColors: true,
  });
  applyWind(barkFar, { ...barkBase, wet: 0.12, barkMottle: 0.32, moss: 0.32 });
  // LOD2 远景森林轮廓：纯顶点色（无贴图）的极低成本材质
  const lod2 = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });

  // ---- 树叶：阔叶 / 枫叶 / 灌木 / 蕨 ---- 统一风场 + 透光 + 冠层明暗 + 湿润
  const oakLeaf = foliageMaterial(tex.oakCluster, 0x6fa447, {
    amp: 0.62,
    flutter: 0.05,
    leafShiver: 0.035,
    stiff: 0.82,
    secondary: 0.82,
    translucency: 0.34,
    innerShade: 0.55,
    wet: 0.14,
  });
  const mapleLeaf = foliageMaterial(tex.mapleCluster, 0xffffff, {
    amp: 0.68,
    flutter: 0.055,
    leafShiver: 0.04,
    stiff: 0.78,
    secondary: 0.86,
    translucency: 0.32,
    innerShade: 0.55,
    wet: 0.14,
  });
  const broadLeaf = foliageMaterial(tex.broadLeafCluster, 0x4b8c3d, {
    amp: 0.72,
    flutter: 0.065,
    leafShiver: 0.045,
    stiff: 0.75,
    secondary: 0.9,
    translucency: 0.38,
    innerShade: 0.5,
    wet: 0.16,
  });
  // 针叶：较硬挺、频率略高、振幅小、细颤小而频
  const pineLeaf = coniferMaterial(tex.pineSpray, 0x55804a, {
    amp: 0.5,
    flutter: 0.04,
    leafShiver: 0.03,
    stiff: 1.25,
    secondary: 0.55,
    translucency: 0.24,
    innerShade: 0.52,
    wet: 0.12,
  });
  const firLeaf = coniferMaterial(tex.firSpray, 0x3c6a4b, {
    amp: 0.44,
    flutter: 0.035,
    leafShiver: 0.026,
    stiff: 1.32,
    secondary: 0.5,
    translucency: 0.22,
    innerShade: 0.56,
    wet: 0.12,
  });
  const fern = foliageMaterial(tex.fernFrond, 0x93c65b, {
    amp: 0.4,
    flutter: 0.065,
    leafShiver: 0,
    stiff: 1.1,
    secondary: 0.74,
    slim: true,
    playerBend: 0.9,
    translucency: 0.3,
    innerShade: 0.28,
    wet: 0.18,
    varied: true,
    bladeKind: 2,
    alphaTest: 0.3,
  });
  const creeper = foliageMaterial(tex.creeperLeaves, 0x6b9c46, {
    amp: 0.5,
    flutter: 0.06,
    leafShiver: 0.035,
    wave: true,
    stiff: 1.0,
    secondary: 0.8,
    translucency: 0.3,
    innerShade: 0.32,
    wet: 0.12,
  });
  // 灌木与竹叶：面积大、遮挡多，使用轻量「简单湿润」路径（不做逐片元透光 / 冠层明暗计算）
  const bushLeaf = foliageMaterial(tex.oakCluster, 0x5a9745, {
    amp: 0.38,
    flutter: 0.035,
    leafShiver: 0.028,
    stiff: 1.05,
    secondary: 0.78,
    playerBend: 0.5,
    wet: 0.16,
    leaf: false,
    varied: true,
    bladeKind: 3,
  });
  const bambooLeaf = foliageMaterial(tex.broadLeafCluster, 0x5c983e, {
    amp: 0.5,
    flutter: 0.07,
    leafShiver: 0.04,
    stiff: 1.2,
    secondary: 0.7,
    wet: 0.12,
    leaf: false,
  });

  const banana = new THREE.MeshLambertMaterial({
    map: tex.bigLeaf,
    color: 0xffffff,
    side: THREE.DoubleSide,
    vertexColors: true,
  });
  // 芭蕉大叶：单叶覆盖面积大，使用轻量「简单湿润」路径避免大像素 overdraw 上的额外片元开销
  applyWind(banana, {
    amp: 0.42,
    flutter: 0.08,
    leafShiver: 0.04,
    stiff: 0.95,
    secondary: 0.76,
    playerBend: 0.7,
    wet: 0.12,
    leaf: false,
  });

  // 草叶（立体草簇）：整齐草浪 + 高频细颤 + 玩家推草 + 雨天湿润 + 轻微透光
  const grass = new THREE.MeshLambertMaterial({
    color: new THREE.Color().setRGB(1.8, 1.7, 1.75),
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  applyWind(grass, {
    amp: 0.62,
    flutter: 0.03,
    leafShiver: 0,
    stiff: 1.0,
    secondary: 0.6,
    grass: true,
    slim: true,
    playerBend: 1.0,
    wet: 0.24,
    leaf: false,
    varied: true,
  });

  // 草毯卡片：随风起伏的行进草浪（与草簇同相位，但幅度略小、更柔和）
  const grassCard = new THREE.MeshLambertMaterial({
    map: tex.grassCard,
    color: new THREE.Color().setRGB(1.9, 1.82, 2.05),
    vertexColors: true,
    alphaTest: 0.3,
    side: THREE.DoubleSide,
  });
  applyWind(grassCard, {
    amp: 0.5,
    flutter: 0.032,
    leafShiver: 0,
    stiff: 1.0,
    secondary: 0.55,
    grass: true,
    slim: true,
    playerBend: 1.0,
    wet: 0.24,
    leaf: false,
    varied: true,
  });

  // LOD1 稀疏草毯：同贴图的低成本风场变体（单波 + 无噪声 / 无局地阵风）
  const grassCardFar = new THREE.MeshLambertMaterial({
    map: tex.grassCard,
    color: new THREE.Color().setRGB(1.9, 1.82, 2.05),
    vertexColors: true,
    alphaTest: 0.3,
    side: THREE.DoubleSide,
  });
  applyWind(grassCardFar, {
    amp: 0.5,
    flutter: 0.03,
    leafShiver: 0,
    stiff: 1.0,
    secondary: 0.5,
    grass: true,
    slim: true,
    playerBend: 0,
    wet: 0.24,
    leaf: false,
    varied: true,
    cheap: true,
  });

  const flower = new THREE.MeshLambertMaterial({
    color: new THREE.Color().setRGB(1.2, 1.16, 1.16),
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  applyWind(flower, {
    amp: 0.4,
    flutter: 0.028,
    leafShiver: 0,
    stiff: 1.1,
    secondary: 0.66,
    slim: true,
    playerBend: 0.9,
    wet: 0.16,
    leaf: false,
    varied: true,
    bladeKind: 1,
  });

  const bamboo = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
  });
  applyWind(bamboo, {
    amp: 0.92,
    flutter: 0.03,
    leafShiver: 0,
    wave: true,
    stiff: 1.08,
    secondary: 0.5,
    wet: 0.1,
    leaf: false,
  });

  const reeds = new THREE.MeshLambertMaterial({
    color: new THREE.Color().setRGB(1.25, 1.25, 1.2),
    vertexColors: true,
    side: THREE.DoubleSide,
  });
  applyWind(reeds, {
    amp: 0.62,
    flutter: 0.036,
    leafShiver: 0,
    stiff: 1.0,
    secondary: 0.7,
    slim: true,
    playerBend: 0.85,
    wet: 0.12,
    leaf: false,
    varied: true,
    bladeKind: 0,
  });

  return {
    bark,
    barkFar,
    barkAncient,
    barkPale,
    oakLeaf,
    mapleLeaf,
    broadLeaf,
    pineLeaf,
    firLeaf,
    fern,
    creeper,
    bushLeaf,
    banana,
    grass,
    flower,
    bamboo,
    bambooLeaf,
    reeds,
    grassCard,
    grassCardFar,
    lod2,
  };
}

/** 远景 LOD 专用树冠材质：更低 alphaTest，避免 mipmap 平均后树冠在远处消失（仍接入统一风场） */
export function createFarFoliageMaterials(tex: TextureSet): Record<'oak' | 'maple' | 'pine' | 'fir', THREE.Material> {
  return {
    oak: foliageMaterial(tex.oakCluster, 0x6fa447, {
      amp: 0.62,
      flutter: 0.05,
      leafShiver: 0.02,
      stiff: 0.82,
      secondary: 0.82,
      translucency: 0.3,
      innerShade: 0.55,
      wet: 0.12,
      alphaTest: 0.22,
    }),
    maple: foliageMaterial(tex.mapleCluster, 0xffffff, {
      amp: 0.68,
      flutter: 0.055,
      leafShiver: 0.025,
      stiff: 0.78,
      secondary: 0.86,
      translucency: 0.28,
      innerShade: 0.55,
      wet: 0.12,
      alphaTest: 0.22,
    }),
    pine: coniferMaterial(tex.pineSpray, 0x55804a, {
      amp: 0.5,
      flutter: 0.04,
      leafShiver: 0.024,
      stiff: 1.25,
      secondary: 0.55,
      translucency: 0.22,
      innerShade: 0.52,
      wet: 0.1,
      alphaTest: 0.2,
    }),
    fir: coniferMaterial(tex.firSpray, 0x3c6a4b, {
      amp: 0.44,
      flutter: 0.035,
      leafShiver: 0.02,
      stiff: 1.32,
      secondary: 0.5,
      translucency: 0.2,
      innerShade: 0.56,
      wet: 0.1,
      alphaTest: 0.2,
    }),
  };
}

/**
 * 创建支持屏幕门抖动淡入淡出的材质克隆（用于 Chunk LOD 平滑过渡）。
 * 克隆共享原材质的着色器程序（customProgramCacheKey 一致），仅 uFade uniform 独立。
 */
export function makeFadeVariant(base: THREE.Material): { material: THREE.Material; setFade: (v: number) => void } | null {
  const anyBase = base as THREE.Material & { uniforms?: Record<string, { value: unknown }>; userData?: Record<string, unknown> };
  if ((base as THREE.ShaderMaterial).isShaderMaterial && anyBase.uniforms) {
    const clonedUniforms: Record<string, { value: unknown }> = { ...anyBase.uniforms, uFade: { value: 1 } };
    const sm = base as THREE.ShaderMaterial;
    const m = new THREE.ShaderMaterial({
      uniforms: clonedUniforms,
      vertexShader: sm.vertexShader,
      fragmentShader: sm.fragmentShader,
      side: sm.side,
      vertexColors: sm.vertexColors,
      transparent: sm.transparent,
      depthWrite: sm.depthWrite,
      depthTest: sm.depthTest,
      fog: sm.fog,
    });
    m.customProgramCacheKey = () => 'fade-' + (sm.customProgramCacheKey ? sm.customProgramCacheKey() : 'shader');
    m.userData = { ...(sm.userData || {}), chunkClone: true };
    return {
      material: m,
      setFade: (v: number) => {
        clonedUniforms.uFade.value = v;
      },
    };
  }
  const m = base.clone() as THREE.Material & { userData?: Record<string, unknown> };
  m.userData = { ...(m.userData || {}), chunkClone: true };
  const uFade = { value: 1 };
  const baseHook = (base as THREE.Material & { onBeforeCompile?: (shader: unknown, renderer: unknown) => void }).onBeforeCompile;
  const hasHook = typeof baseHook === 'function' && baseHook !== THREE.Material.prototype.onBeforeCompile;
  const baseKeyFn = (base as THREE.Material & { customProgramCacheKey?: () => string }).customProgramCacheKey;
  const baseIsCustomKey = typeof baseKeyFn === 'function' && (base as THREE.Material).hasOwnProperty('onBeforeCompile');
  const baseKey = baseIsCustomKey && baseKeyFn ? baseKeyFn.call(base) : base.type;
  const fadeKey = `fade-${baseKey}-${(base as THREE.MeshLambertMaterial).map ? 'map' : 'nomap'}`;
  m.onBeforeCompile = (shader: THREE.WebGLProgramParametersWithUniforms, renderer: THREE.WebGLRenderer) => {
    if (hasHook) baseHook!.call(base, shader, renderer);
    shader.uniforms.uFade = uFade;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uFade;')
      .replace(
        'void main() {',
        `void main() {
          if (uFade < 0.999) {
            float fadeHash = fract(sin(dot(floor(gl_FragCoord.xy), vec2(12.9898, 78.233))) * 43758.5453);
            if (fadeHash > uFade) discard;
          }`,
      );
  };
  m.customProgramCacheKey = () => fadeKey;
  m.needsUpdate = true;
  return {
    material: m,
    setFade: (v: number) => {
      uFade.value = v;
    },
  };
}

/** 给几何体快速附加 aWind 属性（按 y 比例或固定权重） */
export function attachWindByHeight(geo: THREE.BufferGeometry, maxWeight = 1, power = 1.5): THREE.BufferGeometry {
  const pos = geo.getAttribute('position');
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const span = maxY - minY || 1;
  const arr = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const t = (pos.getY(i) - minY) / span;
    arr[i] = Math.pow(t, power) * maxWeight;
  }
  geo.setAttribute('aWind', new THREE.BufferAttribute(arr, 1));
  return geo;
}

/** 给几何体填充固定权重 aWind（若不存在） */
export function ensureWind(geo: THREE.BufferGeometry, weight = 0): THREE.BufferGeometry {
  if (!geo.getAttribute('aWind')) {
    const n = geo.getAttribute('position').count;
    geo.setAttribute('aWind', new THREE.BufferAttribute(new Float32Array(n).fill(weight), 1));
  }
  return geo;
}
