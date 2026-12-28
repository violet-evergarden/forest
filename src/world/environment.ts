import * as THREE from 'three';
import { clamp, fbm, lerp, smoothstep } from '../core/noise';
import { POOL, WATERFALL, WORLD, biomeWeights, river } from './config';
import {
  envUniforms,
  WIND_LEVEL_NAMES,
  type EnvPlayerInfo,
  type EnvSnapshot,
  type WeatherKind,
  type WeatherSnapshot,
  type WindLevel,
  type WindSnapshot,
} from './envUniforms';

/**
 * EnvironmentController —— 统一环境控制器
 *
 * 负责三件相互耦合的事，并把结果写入 `envUniforms` 供所有视觉/音频系统共享：
 *   1. WindSystem：缓慢变化的基准风力 + 逐渐转向的风向 + 随机阵风（沿风向行进的风浪）
 *   2. WeatherSystem：晴 / 多云 / 轻雾 / 小雨 的平滑切换与湿度积累
 *   3. 玩家交互状态：移动推草力（缓慢恢复）、水面涟漪环、瀑布接近度、区域风力倍率
 *
 * 所有调度都只是标量运算（每帧 < 0.02ms），不涉及对象分配（除 snapshots）。
 */

const REGION_RES = 64;
const REGION_MIN = -WORLD.half;
const REGION_SIZE = WORLD.size;

/**
 * 环境纹理（64×64 RGBA）：
 *   R 通道 = 区域风力倍率（0..1 → shader 映射 0.55..1.40，覆盖整个 512m 世界，Clamp 语义）
 *   G/B 通道 = 可平铺周期噪声（用于风浪相位扭曲 / 斑块包络；shader 以 uv*4 Repeat 采样，1 次纹理采样替代逐顶点值噪声 ALU）
 */
function buildRegionWindTexture(): THREE.DataTexture {
  const S = 64;
  const data = new Uint8Array(S * S * 4);
  const lat = (x: number, y: number, period: number, seed: number): number => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = x - ix;
    const fy = y - iy;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const x0 = ((ix % period) + period) % period;
    const y0 = ((iy % period) + period) % period;
    const x1 = (x0 + 1) % period;
    const y1 = (y0 + 1) % period;
    const h = (a: number, b: number) => {
      const v = Math.sin(a * 127.1 + b * 311.7 + seed * 74.7) * 43758.5453;
      return v - Math.floor(v);
    };
    const a = h(x0, y0), b = h(x1, y0), c = h(x0, y1), d = h(x1, y1);
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
  const pfbm = (u: number, v: number, basePeriod: number, octaves: number, seed: number): number => {
    let sum = 0, amp = 1, norm = 0, p = basePeriod;
    for (let o = 0; o < octaves; o++) {
      sum += amp * lat(u * p, v * p, p, seed + o * 13);
      norm += amp;
      amp *= 0.5;
      p *= 2;
    }
    return sum / norm;
  };
  for (let gy = 0; gy < S; gy++) {
    const z = REGION_MIN + ((gy + 0.5) / S) * REGION_SIZE;
    const v = (gy + 0.5) / S;
    for (let gx = 0; gx < S; gx++) {
      const x = REGION_MIN + ((gx + 0.5) / S) * REGION_SIZE;
      const u = (gx + 0.5) / S;
      const w = biomeWeights(x, z);
      const ws = w.meadow + w.deep + w.jungle + w.ancient + w.valley + w.falls;
      const norm = ws > 0.001 ? 1 / ws : 1;
      const meadow = w.meadow * norm;
      const deep = w.deep * norm;
      const jungle = w.jungle * norm;
      const ancient = w.ancient * norm;
      const valley = w.valley * norm;
      const falls = w.falls * norm;
      // 开阔地（草甸 / 山谷 / 瀑布台地）风大，密林与丛林内被树冠遮挡风小
      let val =
        0.42 +
        meadow * 0.2 +
        valley * 0.24 +
        falls * 0.26 -
        deep * 0.14 -
        jungle * 0.1 -
        ancient * 0.08;
      // 河面与瀑布水潭附近更开阔
      const rq = river.query(x, z);
      const nearRiver = 1 - smoothstep(0, 16, Math.max(0, rq.dist - rq.halfWidth));
      val += nearRiver * 0.08;
      const dPool = Math.hypot(x - POOL.x, z - POOL.z);
      val += (1 - smoothstep(14, 34, dPool)) * 0.1;
      // 大尺度自然起伏与局部遮蔽
      val += (fbm(x * 0.013 + 3.7, z * 0.013 - 1.9, 3, 301) - 0.5) * 0.22;
      val += (fbm(x * 0.052, z * 0.052, 2, 311) - 0.5) * 0.1;
      const c = Math.round(clamp(val, 0.02, 0.98) * 255);
      // 可平铺噪声：G = 相位扭曲（周期 4 格 / 3 倍频），B = 斑块包络（周期 3 格 / 2 倍频）
      const gn = pfbm(u, v, 4, 3, 17) * 0.72 + pfbm(u + 0.37, v + 0.61, 8, 2, 29) * 0.28;
      const bn = pfbm(u + 0.23, v + 0.47, 3, 2, 53) * 0.7 + pfbm(u + 0.11, v + 0.83, 6, 2, 71) * 0.3;
      const o = (gy * S + gx) * 4;
      data[o] = c;
      data[o + 1] = Math.round(clamp(gn, 0, 1) * 255);
      data[o + 2] = Math.round(clamp(bn, 0, 1) * 255);
      data[o + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'wind-region-map';
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

interface WeatherParams {
  cloud: number;
  rain: number;
  fog: number;
}

const WEATHER_PARAMS: Record<WeatherKind, WeatherParams> = {
  sunny: { cloud: 0.14, rain: 0, fog: 0.02 },
  cloudy: { cloud: 0.62, rain: 0, fog: 0.08 },
  fog: { cloud: 0.5, rain: 0, fog: 0.88 },
  rain: { cloud: 0.86, rain: 1.0, fog: 0.32 },
};

/** 天气自动切换的转移权重 */
const WEATHER_NEXT: Record<WeatherKind, [WeatherKind, number][]> = {
  sunny: [
    ['cloudy', 0.48],
    ['fog', 0.28],
    ['rain', 0.12],
    ['sunny', 0.12],
  ],
  cloudy: [
    ['sunny', 0.38],
    ['fog', 0.18],
    ['rain', 0.44],
  ],
  fog: [
    ['sunny', 0.34],
    ['cloudy', 0.44],
    ['rain', 0.22],
  ],
  rain: [
    ['cloudy', 0.55],
    ['sunny', 0.3],
    ['fog', 0.15],
  ],
};

function pickWeighted<T>(list: [T, number][], r: number): T {
  let acc = 0;
  for (const [v, w] of list) {
    acc += w;
    if (r <= acc) return v;
  }
  return list[list.length - 1][0];
}

/** 简单确定性随机（避免依赖 Math.random 的可复现性问题） */
function hash1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

interface LocalGust {
  active: boolean;
  ox: number;
  oz: number;
  dx: number;
  dz: number;
  speed: number;
  age: number;
  life: number;
  radius: number;
  frontWidth: number;
  peak: number;
}

const LOCAL_GUST_COUNT = 3;

export class EnvironmentController {
  readonly regionTex: THREE.DataTexture;

  // ---- 风场状态 ----
  private windAngle = 0.9;
  private windDirX = Math.cos(0.9);
  private windDirZ = Math.sin(0.9);
  private windBase = 0.4;
  private windStrength = 0.4;
  private windSway = 0.66;
  private gustEnv = 0;
  private gustT = -1;
  private gustDur = 5;
  private gustAmp = 0.6;
  private gustDirOff = 0;
  private gustSeed = 0;
  private nextGustIn = 7;
  private wavePhase = 0;
  private windSnap: WindSnapshot = {
    dirX: 1,
    dirZ: 0,
    angle: 0,
    strength: 0.4,
    base: 0.4,
    gust: 0,
    localGust: 0,
    level: 'normal',
    levelName: WIND_LEVEL_NAMES.normal,
    sway: 0.66,
  };

  // ---- 局地传播阵风（在草地上扫过的阵风前沿，最多 3 条同时存在）----
  private gusts: LocalGust[] = [];
  private localGustTimer = 4.5;
  private localGustPeak = 0;
  private windOverride: number | null = null;
  private lastCamX = 0;
  private lastCamZ = 0;
  private lastCamFwdX = 0;
  private lastCamFwdZ = -1;
  private tmpFwd = new THREE.Vector3();

  // ---- 天气状态 ----
  private weatherKind: WeatherKind = 'sunny';
  private weatherTarget: WeatherKind = 'sunny';
  private weatherStart: WeatherParams = { ...WEATHER_PARAMS.sunny };
  private weatherTo: WeatherParams = { ...WEATHER_PARAMS.sunny };
  private weatherCur: WeatherParams = { ...WEATHER_PARAMS.sunny };
  private weatherTransT = 1;
  private weatherTransDur = 10;
  private weatherTimer = 34;
  weatherAuto = true;
  private wetness = 0;
  private dim = 0;
  private weatherSnap: WeatherSnapshot = {
    cloudCover: 0.14,
    rain: 0,
    fog: 0.02,
    wetness: 0,
    dim: 0,
    kind: 'sunny',
    target: 'sunny',
    transitioning: false,
    auto: true,
  };

  // ---- 玩家交互 ----
  private bendX = 0;
  private bendZ = 0;
  private bendMag = 0;
  private rippleIdx = 0;
  private fallsProx = 0;
  private fallsBase = new THREE.Vector3(WATERFALL.x, POOL.waterY + 2, WATERFALL.baseZ + 1.5);
  envSnap: EnvSnapshot;

  constructor() {
    this.regionTex = buildRegionWindTexture();
    envUniforms.uWindRegionTex.value = this.regionTex;
    envUniforms.uWindRegionMin.value.set(REGION_MIN, REGION_MIN);
    envUniforms.uWindRegionInvSize.value = 1 / REGION_SIZE;
    for (let i = 0; i < LOCAL_GUST_COUNT; i++) {
      this.gusts.push({ active: false, ox: 0, oz: 0, dx: 1, dz: 0, speed: 10, age: 0, life: 3.5, radius: 12, frontWidth: 6, peak: 0.8 });
    }
    this.weatherTimer = 28 + hash1(1) * 14;
    envUniforms.uFallsFocus.value.set(WATERFALL.x, WATERFALL.baseZ + 2.0);
    this.envSnap = {
      time: 0,
      wind: this.windSnap,
      weather: this.weatherSnap,
      regionWind: 1,
      fallsProximity: 0,
    };
    // 初始化 uniform，避免首帧使用未设置值
    this.writeUniforms();
  }

  /** 查询某点区域风力倍率（0.55..1.40），与 shader 的 envRegionWind 采样同一张纹理 */
  sampleRegionWind(x: number, z: number): number {
    const data = this.regionTex.image.data as Uint8Array;
    const fx = clamp(((x - REGION_MIN) / REGION_SIZE) * REGION_RES - 0.5, 0, REGION_RES - 1.001);
    const fz = clamp(((z - REGION_MIN) / REGION_SIZE) * REGION_RES - 0.5, 0, REGION_RES - 1.001);
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const k00 = (iz * REGION_RES + ix) * 4;
    const k10 = k00 + 4;
    const k01 = k00 + REGION_RES * 4;
    const k11 = k01 + 4;
    const r =
      (data[k00] * (1 - tx) + data[k10] * tx) * (1 - tz) + (data[k01] * (1 - tx) + data[k11] * tx) * tz;
    return 0.55 + (r / 255) * 0.85;
  }

  // -------------------------------------------------------------------------
  // 外部控制（调试 / 键盘 / 测试）
  // -------------------------------------------------------------------------
  setWeather(kind: WeatherKind, instant = false, duration = 9) {
    if (kind === this.weatherTarget && !instant) return;
    if (kind === this.weatherTarget && this.weatherTransT < 1) return;
    this.weatherTarget = kind;
    this.weatherStart = { ...this.weatherCur };
    this.weatherTo = { ...WEATHER_PARAMS[kind] };
    if (instant) {
      this.weatherKind = kind;
      this.weatherCur = { ...this.weatherTo };
      this.weatherTransT = 1;
      if (kind === 'rain') this.wetness = Math.max(this.wetness, 0.55);
    } else {
      this.weatherTransT = 0;
      this.weatherTransDur = Math.max(2.5, duration);
    }
    // 手动切换后重置自动调度计时
    this.weatherTimer = 38 + hash1(this.weatherTimer * 3.1 + this.windBase * 17.0) * 30;
  }

  /** 循环切换 晴 → 多云 → 轻雾 → 小雨 → 晴 */
  cycleWeather(): WeatherKind {
    const order: WeatherKind[] = ['sunny', 'cloudy', 'fog', 'rain'];
    const next = order[(order.indexOf(this.weatherTarget) + 1) % order.length];
    this.setWeather(next, false, 7.5);
    return next;
  }

  forceGust(amp = 0.75) {
    this.startGust(clamp(amp, 0.25, 1.1));
    // 同步生成一条从前方扫过的局地阵风（若槽位可用），让草浪可见地经过相机附近
    this.spawnLocalGust(clamp(amp * 1.05, 0.5, 1.15));
  }

  /** 调试 / 测试：临时固定基准风力（传 null 恢复自动变化） */
  setWindOverride(v: number | null) {
    this.windOverride = v;
  }

  /** 调试 / 测试：在前方生成一条局地阵风，返回是否成功 */
  forceLocalGust(peak = 0.9): boolean {
    return this.spawnLocalGust(clamp(peak, 0.25, 1.25));
  }

  private spawnLocalGust(peakScale: number, camX?: number, camZ?: number, fwdX?: number, fwdZ?: number): boolean {
    const g = this.gusts.find((it) => !it.active);
    if (!g) return false;
    const cx = camX ?? this.lastCamX;
    const cz = camZ ?? this.lastCamZ;
    const fx = fwdX ?? this.lastCamFwdX;
    const fz = fwdZ ?? this.lastCamFwdZ;
    const rx = -fz;
    const rz = fx;
    // 目标点：镜头前方 5–13m、左右 ±9m 的草地
    const ahead = 5 + hash1(this.gustSeed * 1.9 + 0.7) * 8;
    const side = (hash1(this.gustSeed * 2.7 + 1.3) - 0.5) * 18;
    const tx = cx + fx * ahead + rx * side;
    const tz = cz + fz * ahead + rz * side;
    // 传播方向：与主风向夹角 ±0.5rad 内随机
    const angOff = (hash1(this.gustSeed * 3.3 + 2.1) - 0.5) * 1.0;
    const ca = Math.cos(angOff);
    const sa = Math.sin(angOff);
    const dx = this.windDirX * ca - this.windDirZ * sa;
    const dz = this.windDirX * sa + this.windDirZ * ca;
    const speed = 7.5 + hash1(this.gustSeed * 4.1 + 0.9) * 4.5;
    const life = 2.6 + hash1(this.gustSeed * 5.3 + 3.1) * 1.9;
    g.active = true;
    g.dx = dx;
    g.dz = dz;
    g.speed = speed;
    g.life = life;
    g.age = 0;
    g.radius = 7.5 + hash1(this.gustSeed * 6.7 + 1.7) * 8.5;
    g.frontWidth = 4.6 + hash1(this.gustSeed * 7.9 + 2.3) * 4.2;
    g.peak = peakScale;
    // 起点位于目标点逆风侧：经过约 52% 生命周期时前沿恰好扫过目标点
    const back = speed * life * 0.52;
    g.ox = tx - dx * back;
    g.oz = tz - dz * back;
    this.gustSeed += 1.37;
    return true;
  }

  private startGust(amp: number) {
    this.gustT = 0;
    this.gustDur = 3.8 + hash1(this.gustSeed + 3.3) * 3.2;
    this.gustAmp = amp;
    this.gustDirOff = (hash1(this.gustSeed + 7.7) - 0.5) * 0.42;
    this.gustSeed += 1.37;
  }

  // -------------------------------------------------------------------------
  // 每帧更新
  // -------------------------------------------------------------------------
  update(dt: number, elapsed: number, camera: THREE.PerspectiveCamera, player: EnvPlayerInfo, regionWindAtPlayer: number): EnvSnapshot {
    const t = elapsed;
    // 记录相机位置与前方方向（用于生成局地阵风的落点）
    this.lastCamX = camera.position.x;
    this.lastCamZ = camera.position.z;
    camera.getWorldDirection(this.tmpFwd);
    this.lastCamFwdX = this.tmpFwd.x;
    this.lastCamFwdZ = this.tmpFwd.z;

    // ---------- 1) 天气调度与混合 ----------
    if (this.weatherAuto) {
      this.weatherTimer -= dt;
      if (this.weatherTimer <= 0) {
        const r = hash1(t * 0.731 + this.weatherTimer * 1.3);
        const next = pickWeighted(WEATHER_NEXT[this.weatherTarget], r);
        if (next !== this.weatherTarget) this.setWeather(next, false, 9 + hash1(r * 91.7) * 4.5);
        this.weatherTimer = 34 + hash1(t * 0.37 + r * 13.0) * 34;
      }
    }
    if (this.weatherTransT < 1) {
      this.weatherTransT = Math.min(1, this.weatherTransT + dt / this.weatherTransDur);
      const k = smoothstep(0, 1, this.weatherTransT);
      this.weatherCur.cloud = lerp(this.weatherStart.cloud, this.weatherTo.cloud, k);
      this.weatherCur.rain = lerp(this.weatherStart.rain, this.weatherTo.rain, k);
      this.weatherCur.fog = lerp(this.weatherStart.fog, this.weatherTo.fog, k);
      if (this.weatherTransT >= 1) this.weatherKind = this.weatherTarget;
    }
    const w = this.weatherCur;
    // 地面湿度：下雨时逐渐变湿，雨停后缓慢变干
    if (w.rain > 0.12) this.wetness = Math.min(0.95, this.wetness + dt * (0.07 + w.rain * 0.12));
    else this.wetness = Math.max(0, this.wetness - dt * 0.03);
    // 光照压暗：云层遮挡 + 降雨 + 雾
    const dimTarget = clamp(w.cloud * 0.4 + w.rain * 0.3 + w.fog * 0.08, 0, 0.72);
    this.dim = lerp(this.dim, dimTarget, 1 - Math.exp(-dt * 1.5));

    // ---------- 2) 风场：缓慢基准 + 渐变风向 + 随机阵风 ----------
    const rainBoost = w.rain * 0.12;
    const baseRaw =
      0.4 +
      0.19 * Math.sin(t * 0.037 + 0.5) +
      0.11 * Math.sin(t * 0.071 + 2.1) +
      0.07 * Math.sin(t * 0.131 + 4.2) +
      0.04 * Math.sin(t * 0.29 + 1.3) +
      rainBoost +
      (w.cloud - 0.25) * 0.08;
    if (this.windOverride !== null) {
      this.windBase = lerp(this.windBase, clamp(this.windOverride, 0.05, 1.2), 1 - Math.exp(-dt * 2.5));
    } else {
      this.windBase = lerp(this.windBase, clamp(baseRaw, 0.1, 0.95), 1 - Math.exp(-dt * 0.8));
    }

    // 阵风调度
    if (this.gustT >= 0) {
      this.gustT += dt;
      const p = this.gustT / this.gustDur;
      if (p >= 1) {
        this.gustT = -1;
        this.gustEnv = 0;
        this.nextGustIn = (7.5 + hash1(this.gustSeed + 1.1) * 12) * (1 - rainBoost * 1.2);
      } else {
        const attack = smoothstep(0, 0.22, p);
        const release = 1 - smoothstep(0.6, 1, p);
        const flicker = 0.8 + 0.2 * Math.sin(this.gustT * 3.1 + this.gustSeed * 5.0);
        this.gustEnv = lerp(this.gustEnv, this.gustAmp * attack * release * flicker, 1 - Math.exp(-dt * 5));
      }
    } else {
      this.nextGustIn -= dt * (1 + rainBoost * 1.5);
      if (this.nextGustIn <= 0) this.startGust(0.42 + hash1(t * 0.53 + this.gustSeed) * 0.55);
      this.gustEnv = Math.max(0, this.gustEnv - dt * 0.7);
    }

    // 局地传播阵风：按风力等级 / 天气调整生成频率与强度，最多 3 条同时存在
    this.localGustTimer -= dt;
    if (this.localGustTimer <= 0) {
      const lvlStrong = this.windBase + this.gustEnv;
      const breeze = lvlStrong < 0.38;
      const strong = lvlStrong > 0.72;
      let peak: number;
      if (breeze) peak = 0.34 + hash1(t * 0.41 + this.gustSeed) * 0.22;
      else if (strong) peak = 0.78 + hash1(t * 0.41 + this.gustSeed) * 0.38;
      else peak = 0.52 + hash1(t * 0.41 + this.gustSeed) * 0.32;
      peak *= 1 + w.rain * 0.12;
      this.spawnLocalGust(peak);
      const baseInterval = breeze ? 6.5 : strong ? 3.2 : 4.6;
      this.localGustTimer = (baseInterval + hash1(t * 0.73 + this.gustSeed) * (breeze ? 5.5 : 3.6)) * (1 - w.rain * 0.25);
    }
    let localPeak = 0;
    let slot = 0;
    for (let i = 0; i < LOCAL_GUST_COUNT; i++) {
      const g = this.gusts[i];
      if (!g.active) continue;
      g.age += dt;
      const tau = g.age / g.life;
      if (tau >= 1) {
        g.active = false;
        continue;
      }
      // 时间包络：起始渐强 → 峰值 → 衰减
      const envT = smoothstep(0, 0.18, tau) * (1 - smoothstep(0.55, 1, tau));
      const strengthEnv = g.peak * envT;
      if (strengthEnv > localPeak) localPeak = strengthEnv;
      // 活跃阵风紧凑打包到前 slot 个槽位，着色器只循环 uGustCount 次
      envUniforms.uGustA.value[slot].set(g.ox, g.oz, g.dx, g.dz);
      envUniforms.uGustB.value[slot].set(g.speed * g.age, g.radius, strengthEnv, g.frontWidth);
      slot++;
    }
    envUniforms.uGustCount.value = slot;
    this.localGustPeak = localPeak;

    const strength = clamp(this.windBase + this.gustEnv + localPeak * 0.16 + 0.035 * Math.sin(t * 0.9 + 1.7), 0.08, 1.6);
    this.windStrength = lerp(this.windStrength, strength, 1 - Math.exp(-dt * 4.5));

    // 风向：多周期缓慢漂移（最大角速度约 0.02 rad/s），阵风时略偏转
    const angTarget = 0.9 + 0.62 * Math.sin(t * 0.0105 + 0.3) + 0.3 * Math.sin(t * 0.0267 + 1.7) + 0.12 * Math.sin(t * 0.061 + 0.9) + this.gustDirOff * this.gustEnv;
    let dAng = angTarget - this.windAngle;
    while (dAng > Math.PI) dAng -= Math.PI * 2;
    while (dAng < -Math.PI) dAng += Math.PI * 2;
    this.windAngle += dAng * (1 - Math.exp(-dt * 1.6)); // 约 0.6s 追上缓慢变化的目标，不会瞬间切换
    this.windDirX = Math.cos(this.windAngle);
    this.windDirZ = Math.sin(this.windAngle);
    this.windSway = 0.26 + this.windStrength * 0.95;

    // 行进风浪相位（米）：波速随风力增大
    this.wavePhase += dt * (3.2 + this.windStrength * 7.8);
    if (this.wavePhase > 1e6) this.wavePhase -= 1e6;

    // ---------- 3) 玩家交互 ----------
    const vx = player.vx;
    const vz = player.vz;
    const sp = player.speed;
    const k = 1 - Math.exp(-dt * 9);
    this.bendX = lerp(this.bendX, vx, k);
    this.bendZ = lerp(this.bendZ, vz, k);
    if (sp < 0.15) {
      // 玩家停下后草丛缓慢回弹（约 0.6s）
      const decay = Math.exp(-dt * 1.7);
      this.bendX *= decay;
      this.bendZ *= decay;
    }
    this.bendMag = lerp(this.bendMag, clamp(sp / 8.4, 0, 1), k);

    // 瀑布接近度（相机到瀑布落点）
    const dxF = camera.position.x - this.fallsBase.x;
    const dyF = camera.position.y - this.fallsBase.y;
    const dzF = camera.position.z - this.fallsBase.z;
    const dF = Math.sqrt(dxF * dxF + dyF * dyF + dzF * dzF);
    const fpTarget = Math.pow(clamp(1 - (dF - 7) / 66, 0, 1), 1.25);
    this.fallsProx = lerp(this.fallsProx, fpTarget, 1 - Math.exp(-dt * 3));

    // ---------- 4) 写入共享 uniform ----------
    envUniforms.uTime.value = elapsed;
    envUniforms.uWindDir.value.set(this.windDirX, this.windDirZ);
    envUniforms.uWindStrength.value = this.windStrength;
    envUniforms.uWindBase.value = this.windBase;
    // 非草地系统（树冠 / 远景 / 花粉）读取一个包含局地阵风分量的全局阵风；
    // 草地的局地阵风由 envLocalGust() 按空间传播包络单独叠加，不会被这里重复放大
    envUniforms.uWindGust.value = clamp(this.gustEnv + localPeak * 0.32, 0, 1.35);
    envUniforms.uWindWave.value = this.wavePhase;
    envUniforms.uWindWaveLen.value = 34 + 6 * Math.sin(t * 0.013);
    envUniforms.uWindSway.value = this.windSway;
    envUniforms.uWeatherRain.value = w.rain;
    envUniforms.uWeatherCloud.value = w.cloud;
    envUniforms.uWeatherFog.value = w.fog;
    envUniforms.uWetness.value = this.wetness;
    envUniforms.uSunDim.value = this.dim;

    envUniforms.uPlayerPos.value.set(player.x, player.y, player.z);
    envUniforms.uPlayerVel.value.set(vx, 0, vz);
    envUniforms.uPlayerBend.value.set(this.bendX, this.bendMag, this.bendZ);
    envUniforms.uFallsProximity.value = this.fallsProx;
    this.writeUniforms();

    // ---------- 5) 快照 ----------
    // 风力等级
    let level: WindLevel;
    if (this.gustEnv > 0.28 && this.windStrength > 0.72) level = 'gust';
    else if (this.windStrength > 0.78) level = 'strong';
    else if (this.windStrength > 0.36) level = 'normal';
    else level = 'breeze';
    const gustShown = Math.max(this.gustEnv, localPeak * 0.85);
    let levelFinal: WindLevel;
    if (gustShown > 0.28 && this.windStrength > 0.68) levelFinal = 'gust';
    else if (this.windStrength > 0.78) levelFinal = 'strong';
    else if (this.windStrength > 0.36) levelFinal = 'normal';
    else levelFinal = 'breeze';
    const ws = this.windSnap;
    ws.dirX = this.windDirX;
    ws.dirZ = this.windDirZ;
    ws.angle = this.windAngle;
    ws.strength = this.windStrength;
    ws.base = this.windBase;
    ws.gust = gustShown;
    ws.localGust = localPeak;
    ws.level = levelFinal;
    ws.levelName = WIND_LEVEL_NAMES[levelFinal];
    ws.sway = this.windSway;

    const wsn = this.weatherSnap;
    wsn.cloudCover = w.cloud;
    wsn.rain = w.rain;
    wsn.fog = w.fog;
    wsn.wetness = this.wetness;
    wsn.dim = this.dim;
    wsn.kind = this.weatherTransT >= 1 ? this.weatherTarget : this.weatherKind;
    wsn.target = this.weatherTarget;
    wsn.transitioning = this.weatherTransT < 1;
    wsn.auto = this.weatherAuto;

    this.envSnap.time = elapsed;
    this.envSnap.regionWind = regionWindAtPlayer;
    this.envSnap.fallsProximity = this.fallsProx;
    return this.envSnap;
  }

  private writeUniforms() {
    // 涟漪环由 triggerRipple 直接写入 envUniforms，这里无需额外处理
  }

  /**
   * 触发一圈水面涟漪（玩家涉水脚步 / 入水水花）。只保留最近 3 圈（环形缓冲，零分配）。
   */
  triggerRipple(x: number, z: number, amplitude: number) {
    const t = envUniforms.uTime.value;
    const r0 = envUniforms.uPlayerRipple0.value;
    const r1 = envUniforms.uPlayerRipple1.value;
    const r2 = envUniforms.uPlayerRipple2.value;
    r2.copy(r1);
    r1.copy(r0);
    r0.set(x, z, t, clamp(amplitude, 0.05, 2.0));
    this.rippleIdx = (this.rippleIdx + 1) % 3;
  }

  /** 最近一次阵风/天气状态文本，用于 HUD 调试 */
  describe(): string {
    const w = WEATHER_INFO_SAFE(this.weatherSnap.kind);
    return `${w} · ${this.windSnap.levelName}`;
  }
}

function WEATHER_INFO_SAFE(k: WeatherKind): string {
  return k === 'sunny' ? '晴朗' : k === 'cloudy' ? '多云' : k === 'fog' ? '轻雾' : '小雨';
}
