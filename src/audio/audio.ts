import { clamp } from '../core/noise';
import { POOL, WATERFALL, river, type BiomeId } from '../world/config';
import { heightAt } from '../world/heightfield';
import type { EnvSnapshot, WeatherKind } from '../world/envUniforms';
import type { TimeOfDay } from '../world/sky';
import { classifyGround, type GroundType } from './ground';

/**
 * 沉浸式 2.0 环境音效引擎（纯程序化 WebAudio，无外部音频文件）
 *
 * 结构：
 *   ├─ L1 森林底噪：分层风声（基准风 / 阵风高频 / 树叶摩擦）+ 极轻环境底噪
 *   ├─ L2 鸟类：按区域分配鸟种音色（鹟/云雀/雀/鸫/䴓/啄木鸟/鹦鹉/巨嘴鸟/树蛙/猫头鹰/鹰/翠鸟/雨燕/渡鸦），
 *   │         远/近、连奏、音高音量随机；Audio Event Scheduler 管理间隔/变体冷却/并发上限
 *   ├─ L3 昆虫：蟋蟀（脉冲 AM）、蝉鸣（正午）、林间细昆虫，随昼夜/天气/区域变化
 *   ├─ L4 随机事件：树枝断裂、落叶、翅膀拍动、远处动物移动、偶发鸟群齐鸣、蛙鸣（加权调度）
 *   ├─ 空间声源：瀑布三层（远/中/近）与河流 10 段（浅滩/深水/急流/礁石起泡）使用 PannerNode 3D 定位；
 *   │           WebAudio Listener 每帧跟随相机；每 0.15s 用 heightAt 对听者→声源连线做地形遮挡检测，
 *   │           平滑驱动低通截止频率与增益
 *   ├─ 雨声层：雨幕噪声 + 枝叶雨点 + 随机雨滴 tick
 *   └─ 脚步：六类地表（普通草地 / 高草丛 / 湿润草地 / 泥土地 / 石头地 / 浅水）独立合成音色，
 *            由位移累计驱动步频（走 ~0.52s/步、跑 ~0.33s/步），入水触发水花
 *
 * 性能：所有持续层节点在 start() 中一次性建立；一次性事件使用预建声部池（one-shot 8 / 脚步 4 / 雨滴 4）；
 * 每帧只做标量运算与少量 setTargetAtTime，环境层参数以 10Hz 更新、遮挡以 ~6.7Hz 更新；无 setInterval。
 */

// ---------------------------------------------------------------------------
// 对外接口
// ---------------------------------------------------------------------------

export interface AudioFrameInfo {
  env: EnvSnapshot;
  listenerX: number;
  listenerY: number;
  listenerZ: number;
  forwardX: number;
  forwardY: number;
  forwardZ: number;
  upX: number;
  upY: number;
  upZ: number;
  playerX: number;
  playerY: number;
  playerZ: number;
  playerVx: number;
  playerVz: number;
  speed: number;
  inWater: boolean;
  waterDepth: number;
  region: BiomeId;
}

export interface AudioLevels {
  river: number;
  waterfall: number;
  wind: number;
  rain: number;
  birds: number;
  crickets: number;
  cicada: number;
  ambience: number;
}

type Timbre = 'pure' | 'flute' | 'reedy' | 'squawk' | 'hoot' | 'trill' | 'croak' | 'drum';

interface BirdVariant {
  notes: number;
  f0: number;
  ratio: number;
  dur: number;
  gap: number;
  bend: number;
  tri: boolean;
  vib: number;
  seed: number;
}

interface BirdSpecies {
  id: string;
  name: string;
  timbre: Timbre;
  vol: number;
  baseF: number;
  variants: BirdVariant[];
  tod: Record<TimeOfDay, number>;
  /** 每个变体的冷却（音频上下文时间）与占用标记（避免相同鸟鸣同时/连续出现） */
  variantReadyAt: number[];
  variantBusy: boolean[];
  lastVariant: number;
  nextAt: number;
}

interface OneShotVoice {
  input: GainNode;
  lpf: BiquadFilterNode;
  panner: PannerNode;
  inUse: boolean;
  freeAt: number;
  species: BirdSpecies | null;
  variant: number;
}

interface StepVoice {
  input: GainNode;
  pan: StereoPannerNode;
  inUse: boolean;
  freeAt: number;
}

interface DropVoice {
  input: GainNode;
  pan: StereoPannerNode;
  inUse: boolean;
  freeAt: number;
}

interface FallsLayer {
  kind: 'far' | 'mid' | 'near';
  gain: GainNode;
  lpf: BiquadFilterNode;
  panner: PannerNode;
  base: number;
  ref: number;
  rolloff: number;
  splashGain: GainNode | null;
  occludedGain: number;
}

interface RiverSeg {
  x: number;
  y: number;
  z: number;
  t: number;
  shallow: boolean;
  deep: boolean;
  base: number;
  gain: GainNode;
  lpf: BiquadFilterNode;
  panner: PannerNode;
  occl: number;
  dist2: number;
  ref: number;
  rolloff: number;
  riffleGain: GainNode | null;
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

function hash1(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function randRange(a: number, b: number): number {
  return a + Math.random() * (b - a);
}

/** 参数平滑：取消过期的自动化事件后滑向目标值（不产生硬切） */
function glide(param: AudioParam, value: number, t: number, tc: number) {
  const tt = Math.max(0, t);
  param.cancelScheduledValues(Math.max(0, tt - 0.05));
  param.setTargetAtTime(value, tt, tc);
}

/** 生成一个鸟种变体（参数带确定性扰动，保证 4 个变体互不相同） */
function mkVar(
  baseF: number,
  notes: [number, number],
  dur: [number, number],
  gap: [number, number],
  seed: number,
  tri: boolean,
  vib: number,
): BirdVariant {
  const r1 = hash1(seed * 1.31 + 0.17);
  const r2 = hash1(seed * 2.17 + 0.53);
  const r3 = hash1(seed * 3.73 + 0.91);
  const r4 = hash1(seed * 5.11 + 0.29);
  const r5 = hash1(seed * 7.31 + 0.61);
  const r6 = hash1(seed * 11.17 + 0.43);
  return {
    notes: Math.round(notes[0] + (notes[1] - notes[0]) * r1),
    f0: baseF * (0.86 + 0.28 * r2),
    ratio: 0.72 + 0.56 * r3,
    dur: dur[0] + (dur[1] - dur[0]) * r4,
    gap: gap[0] + (gap[1] - gap[0]) * r5,
    bend: 0.85 + 0.35 * r6,
    tri,
    vib,
    seed,
  };
}

function mkSpecies(
  id: string,
  name: string,
  timbre: Timbre,
  vol: number,
  baseF: number,
  notes: [number, number],
  dur: [number, number],
  gap: [number, number],
  tod: Record<TimeOfDay, number>,
  vib = 0,
  seedBase = 1,
): BirdSpecies {
  const variants: BirdVariant[] = [];
  for (let i = 0; i < 4; i++) {
    variants.push(mkVar(baseF, notes, dur, gap, seedBase * 13.7 + i * 7.31, i % 2 === 1, vib + i * 0.6));
  }
  return {
    id,
    name,
    timbre,
    vol,
    baseF,
    variants,
    tod,
    variantReadyAt: [0, 0, 0, 0],
    variantBusy: [false, false, false, false],
    lastVariant: -1,
    nextAt: 0,
  };
}

function buildSpecies(): { list: BirdSpecies[]; byId: Record<string, BirdSpecies> } {
  const list: BirdSpecies[] = [
    mkSpecies('warbler', '莺', 'trill', 0.085, 3800, [2, 3], [0.22, 0.34], [0.12, 0.2], { dawn: 1.6, noon: 1.0, dusk: 0.3 }, 0, 1),
    mkSpecies('lark', '云雀', 'flute', 0.08, 2700, [4, 6], [0.09, 0.15], [0.04, 0.08], { dawn: 1.6, noon: 1.1, dusk: 0.22 }, 5.2, 2),
    mkSpecies('finch', '雀', 'pure', 0.075, 4200, [2, 3], [0.06, 0.1], [0.05, 0.1], { dawn: 1.4, noon: 1.0, dusk: 0.5 }, 0, 3),
    mkSpecies('thrush', '鸫', 'flute', 0.075, 1700, [2, 4], [0.16, 0.28], [0.09, 0.16], { dawn: 1.6, noon: 0.7, dusk: 0.6 }, 4.4, 4),
    mkSpecies('nuthatch', '䴓', 'reedy', 0.07, 2300, [2, 4], [0.07, 0.11], [0.05, 0.09], { dawn: 1.0, noon: 1.0, dusk: 0.6 }, 0, 5),
    mkSpecies('woodpecker', '啄木鸟', 'drum', 0.085, 1500, [8, 12], [0.02, 0.03], [0.03, 0.045], { dawn: 1.0, noon: 1.5, dusk: 0.3 }, 0, 6),
    mkSpecies('parrot', '鹦鹉', 'squawk', 0.085, 1300, [1, 2], [0.12, 0.22], [0.1, 0.2], { dawn: 1.7, noon: 1.2, dusk: 0.35 }, 0, 7),
    mkSpecies('toucan', '巨嘴鸟', 'croak', 0.075, 520, [2, 3], [0.18, 0.3], [0.16, 0.26], { dawn: 1.5, noon: 1.0, dusk: 0.7 }, 0, 8),
    mkSpecies('treefrog', '树蛙', 'croak', 0.06, 760, [2, 4], [0.1, 0.16], [0.09, 0.15], { dawn: 0.7, noon: 0.6, dusk: 1.8 }, 0, 9),
    mkSpecies('owl', '猫头鹰', 'hoot', 0.075, 350, [1, 2], [0.3, 0.5], [0.25, 0.4], { dawn: 0.5, noon: 0.05, dusk: 2.6 }, 0, 10),
    mkSpecies('eagle', '鹰', 'flute', 0.085, 2100, [2, 3], [0.22, 0.38], [0.12, 0.2], { dawn: 1.0, noon: 1.3, dusk: 0.6 }, 0, 11),
    mkSpecies('kingfisher', '翠鸟', 'pure', 0.075, 5200, [1, 2], [0.05, 0.08], [0.07, 0.12], { dawn: 1.2, noon: 1.0, dusk: 0.6 }, 0, 12),
    mkSpecies('swift', '雨燕', 'trill', 0.07, 4900, [2, 3], [0.16, 0.26], [0.1, 0.18], { dawn: 1.2, noon: 1.3, dusk: 0.5 }, 0, 13),
    mkSpecies('raven', '渡鸦', 'squawk', 0.075, 760, [2, 3], [0.16, 0.24], [0.14, 0.22], { dawn: 0.9, noon: 0.8, dusk: 0.9 }, 0, 14),
  ];
  const byId: Record<string, BirdSpecies> = {};
  for (const s of list) byId[s.id] = s;
  return { list, byId };
}

const REGION_SPECIES: Record<BiomeId, [string, number][]> = {
  meadow: [
    ['warbler', 3],
    ['lark', 3],
    ['finch', 2],
    ['kingfisher', 0.5],
  ],
  deep: [
    ['thrush', 3],
    ['nuthatch', 2.5],
    ['woodpecker', 2],
    ['owl', 0.6],
    ['finch', 1],
  ],
  jungle: [
    ['parrot', 3],
    ['toucan', 2],
    ['treefrog', 2.5],
    ['woodpecker', 1.5],
    ['warbler', 1],
  ],
  ancient: [
    ['owl', 2.2],
    ['thrush', 2],
    ['woodpecker', 2],
    ['nuthatch', 1.5],
    ['raven', 1],
  ],
  valley: [
    ['eagle', 3],
    ['lark', 2],
    ['raven', 1.5],
    ['swift', 1.5],
  ],
  falls: [
    ['swift', 2.5],
    ['kingfisher', 2],
    ['warbler', 1.5],
    ['treefrog', 2],
  ],
  river: [
    ['kingfisher', 3],
    ['warbler', 2],
    ['finch', 1.5],
    ['treefrog', 1.5],
    ['thrush', 1],
  ],
};

const EVENT_TYPES = ['branch', 'leaves', 'wing', 'animal', 'flock', 'frog'] as const;
type EventType = (typeof EVENT_TYPES)[number];

// ===========================================================================
// AudioEngine
// ===========================================================================

export class AudioEngine {
  // ---- 基础 ----
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private comp: DynamicsCompressorNode | null = null;
  private pink: AudioBuffer | null = null;
  private white: AudioBuffer | null = null;
  private started = false;
  private muted = false;
  private masterVolume = 0.62;
  private timeOfDay: TimeOfDay = 'dawn';
  private pauseWhenHidden = true;
  private onVisibility: (() => void) | null = null;

  // ---- 总线 ----
  private windBus!: GainNode;
  private ambienceBus!: GainNode;
  private insectsBus!: GainNode;
  private rainBus!: GainNode;
  private oneShotBus!: GainNode;
  private stepsBus!: GainNode;
  private riverBus!: GainNode;

  // ---- 持续层节点 ----
  private windBP!: BiquadFilterNode;
  private windLP!: BiquadFilterNode;
  private windGain!: GainNode;
  private windGustLP!: BiquadFilterNode;
  private windGustGain!: GainNode;
  private rustleBP!: BiquadFilterNode;
  private rustleGain!: GainNode;
  private floorGain!: GainNode;
  private cricketGain!: GainNode;
  private cricketPan!: StereoPannerNode;
  private cricketBP!: BiquadFilterNode;
  private cicadaGain!: GainNode;
  private cicadaBP!: BiquadFilterNode;
  private forestInsectGain!: GainNode;
  private rainGain!: GainNode;
  private rainLP!: BiquadFilterNode;
  private rainFolGain!: GainNode;
  private persistent: AudioScheduledSourceNode[] = [];

  // ---- 空间声源 ----
  private fallsLayers: FallsLayer[] = [];
  private riverSegs: RiverSeg[] = [];
  private fallsPos = { x: WATERFALL.x, y: POOL.waterY + 6, z: WATERFALL.baseZ + 1.8 };

  // ---- 声部池 ----
  private voices: OneShotVoice[] = [];
  private stepVoices: StepVoice[] = [];
  private dropVoices: DropVoice[] = [];

  // ---- 鸟类 ----
  private speciesList: BirdSpecies[] = [];
  private speciesById: Record<string, BirdSpecies> = {};

  // ---- 调度 / 状态 ----
  private birdTimer = 1.4;
  private eventTimer = 6.5;
  private dropTimer = 0.2;
  private envTimer = 0;
  private occlTimer = 0;
  private nextEventAt: Record<EventType, number> = { branch: 0, leaves: 0, wing: 0, animal: 0, flock: 0, frog: 0 };
  private lastEvent: EventType | '' = '';
  private recentBirds: string[] = [];

  // ---- 来自 EnvironmentController 的缓存（即使未 start 也保持最新，便于 getState） ----
  private hasEnv = false;
  private usingEnv = false;
  private windStrength = 0.4;
  private windGust = 0;
  private rainAmt = 0;
  private wetness = 0;
  private cloudAmt = 0.2;
  private envFallsProx = 0;
  private envRegionWind = 1;
  private mpX = 0;
  private mpY = 0;
  private mpZ = 0;
  private mSpeed = 0;
  private mInWater = false;
  private mDepth = 0;
  private mRegion: BiomeId = 'meadow';
  private mWeather: WeatherKind = 'sunny';
  private lx = 0;
  private ly = 1.7;
  private lz = 0;
  private listenerTimer = 0;

  // ---- 脚步 ----
  private prevPx = 0;
  private prevPz = 0;
  private hasPrevPos = false;
  private stepDist = 0;
  private stepSide = 1;
  private wasInWater = false;
  private groundNow: GroundType = 'grass';

  // ---- 遮挡 ----
  private occFalls = 0;
  private occFallsTarget = 0;
  private occRiverMin = 0;

  // ---- 旧接口兼容 ----
  private legacyRiver = 0.12;
  private legacyFall = 0.02;
  private lastLegacyUpdate = -10;
  private legacyRiverGain = 0.12;
  private legacyFallGain = 0.02;

  // ---- 统计 ----
  private stats = {
    birds: 0,
    events: 0,
    steps: 0,
    splashes: 0,
    rainTicks: 0,
    flock: 0,
    lastBird: 'none',
    lastBirdVariant: -1,
    lastEvent: 'none',
    lastFoot: 'none',
  };
  private lv: AudioLevels = {
    river: 0,
    waterfall: 0,
    wind: 0,
    rain: 0,
    birds: 0,
    crickets: 0,
    cicada: 0,
    ambience: 0,
  };

  constructor() {
    const sp = buildSpecies();
    this.speciesList = sp.list;
    this.speciesById = sp.byId;
    this.birdTimer = randRange(0.9, 2.2);
    this.eventTimer = randRange(4.5, 8.0);
  }

  get ready(): boolean {
    return this.started;
  }
  get isMuted(): boolean {
    return this.muted;
  }

  // -------------------------------------------------------------------------
  // 启动与图构建
  // -------------------------------------------------------------------------
  async start(): Promise<boolean> {
    if (this.started) {
      if (this.ctx && this.ctx.state === 'suspended') await this.ctx.resume();
      return true;
    }
    try {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return false;
      const ctx = new Ctor({ latencyHint: 'playback' });
      this.ctx = ctx;
      await ctx.resume().catch(() => undefined);

      this.buildGraph();

      this.started = true;
      const now = ctx.currentTime;
      // 初始化一次参数
      this.envTimer = 0;
      this.updateEnvAudio(0);
      this.applyTimeOfDay();
      this.occlTimer = 0;
      this.updateOcclusion();

      // 整体淡入
      this.master!.gain.cancelScheduledValues(Math.max(0, now));
      this.master!.gain.setValueAtTime(0, now);
      this.master!.gain.linearRampToValueAtTime(this.muted ? 0 : this.masterVolume, now + 2.4);

      this.onVisibility = () => {
        if (!this.ctx) return;
        if (document.hidden && this.pauseWhenHidden) void this.ctx.suspend();
        else void this.ctx.resume();
      };
      document.addEventListener('visibilitychange', this.onVisibility);
      return true;
    } catch (err) {
      console.warn('[audio] 初始化失败：', err);
      return false;
    }
  }

  private mkPinkBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = buf.getChannelData(ch);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      // 每声道用不同种子，避免左右声道完全相干
      const seedOff = ch === 0 ? 0 : 0.137;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + white * (0.099 + seedOff * 0.01);
        b1 = 0.963 * b1 + white * 0.2965;
        b2 = 0.57 * b2 + white * 1.0526;
        data[i] = (b0 + b1 + b2 + white * 0.1848) * 0.24;
      }
    }
    return buf;
  }

  private mkWhiteBuffer(ctx: AudioContext, seconds: number): AudioBuffer {
    const len = Math.floor(ctx.sampleRate * seconds);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * 0.55;
    return buf;
  }

  /** 启动时一次性建立全部持续层、空间声源与声部池 */
  private buildGraph() {
    const ctx = this.ctx!;
    const master = ctx.createGain();
    master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.knee.value = 22;
    comp.ratio.value = 4;
    comp.attack.value = 0.004;
    comp.release.value = 0.22;
    master.connect(comp).connect(ctx.destination);
    this.master = master;
    this.comp = comp;

    this.pink = this.mkPinkBuffer(ctx, 4);
    this.white = this.mkWhiteBuffer(ctx, 2);

    const bus = (g: number) => {
      const n = ctx.createGain();
      n.gain.value = g;
      n.connect(master);
      return n;
    };
    this.windBus = bus(1);
    this.ambienceBus = bus(1);
    this.insectsBus = bus(1);
    this.rainBus = bus(1);
    this.oneShotBus = bus(1);
    this.stepsBus = bus(1.15);
    this.riverBus = bus(1);

    this.buildWindAndAmbience(ctx);
    this.buildInsects(ctx);
    this.buildRain(ctx);
    this.buildVoicePools(ctx);
    this.buildFalls(ctx);
    this.buildRiverSegments(ctx);

    // 初始化 Listener
    const L = ctx.listener;
    L.positionX.value = 0;
    L.positionY.value = 1.7;
    L.positionZ.value = 0;
    L.forwardX.value = 0;
    L.forwardY.value = 0;
    L.forwardZ.value = -1;
    L.upX.value = 0;
    L.upY.value = 1;
    L.upZ.value = 0;
  }

  private noiseSource(offset = 0): AudioBufferSourceNode {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    s.buffer = this.pink!;
    s.loop = true;
    s.start(0, offset % 4);
    this.persistent.push(s);
    return s;
  }

  private whiteSource(offset = 0): AudioBufferSourceNode {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    s.buffer = this.white!;
    s.loop = true;
    s.start(0, offset % 2);
    this.persistent.push(s);
    return s;
  }

  private lfo(freq: number, depth: number, target: AudioParam | null, base: number): { osc: OscillatorNode; gain: GainNode } {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = depth;
    osc.connect(g);
    if (target) {
      target.value = base;
      g.connect(target);
    }
    osc.start(0);
    this.persistent.push(osc);
    return { osc, gain: g };
  }

  private buildWindAndAmbience(ctx: AudioContext) {
    // 主风：粉噪 → 带通 → 低通
    this.windBP = ctx.createBiquadFilter();
    this.windBP.type = 'bandpass';
    this.windBP.frequency.value = 380;
    this.windBP.Q.value = 0.55;
    this.windLP = ctx.createBiquadFilter();
    this.windLP.type = 'lowpass';
    this.windLP.frequency.value = 1500;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0.04;
    this.noiseSource(0.0).connect(this.windBP).connect(this.windLP).connect(this.windGain).connect(this.windBus);

    // 阵风高频层：粉噪 → 带通 → 低通（阵风掠过时的呼啸感）
    const gustBP = ctx.createBiquadFilter();
    gustBP.type = 'bandpass';
    gustBP.frequency.value = 760;
    gustBP.Q.value = 0.45;
    this.windGustLP = ctx.createBiquadFilter();
    this.windGustLP.type = 'lowpass';
    this.windGustLP.frequency.value = 2600;
    this.windGustGain = ctx.createGain();
    this.windGustGain.gain.value = 0.0;
    this.noiseSource(1.3).connect(gustBP).connect(this.windGustLP).connect(this.windGustGain).connect(this.windBus);

    // 树叶摩擦层：高频带通，随阵风沙沙起伏
    const rustleHP = ctx.createBiquadFilter();
    rustleHP.type = 'highpass';
    rustleHP.frequency.value = 1500;
    this.rustleBP = ctx.createBiquadFilter();
    this.rustleBP.type = 'bandpass';
    this.rustleBP.frequency.value = 3400;
    this.rustleBP.Q.value = 0.8;
    this.rustleGain = ctx.createGain();
    this.rustleGain.gain.value = 0.008;
    this.noiseSource(2.1).connect(rustleHP).connect(this.rustleBP).connect(this.rustleGain).connect(this.windBus);

    // 极轻环境底噪
    const floorLP = ctx.createBiquadFilter();
    floorLP.type = 'lowpass';
    floorLP.frequency.value = 150;
    this.floorGain = ctx.createGain();
    this.floorGain.gain.value = 0.022;
    this.noiseSource(3.3).connect(floorLP).connect(this.floorGain).connect(this.ambienceBus);
  }

  private buildInsects(ctx: AudioContext) {
    // 蟋蟀：高频带通 + 12.5Hz / 19Hz 双脉冲 AM
    const crHP = ctx.createBiquadFilter();
    crHP.type = 'highpass';
    crHP.frequency.value = 3000;
    this.cricketBP = ctx.createBiquadFilter();
    this.cricketBP.type = 'bandpass';
    this.cricketBP.frequency.value = 4400;
    this.cricketBP.Q.value = 9;
    const crPulse = ctx.createGain();
    crPulse.gain.value = 0.5;
    this.lfo(12.6, 0.42, crPulse.gain, 0.5);
    this.lfo(19.3, 0.1, crPulse.gain, 0.5);
    this.cricketGain = ctx.createGain();
    this.cricketGain.gain.value = 0;
    this.cricketPan = ctx.createStereoPanner();
    this.cricketPan.pan.value = -0.15;
    this.lfo(0.11, 0.35, this.cricketPan.pan, -0.15);
    this.noiseSource(1.7).connect(crHP).connect(this.cricketBP).connect(crPulse).connect(this.cricketGain).connect(this.cricketPan).connect(this.insectsBus);

    // 蝉鸣：白噪 → 5.4kHz 窄带通 + 72Hz 快速 AM（正午）
    this.cicadaBP = ctx.createBiquadFilter();
    this.cicadaBP.type = 'bandpass';
    this.cicadaBP.frequency.value = 5400;
    this.cicadaBP.Q.value = 3.2;
    const ciPulse = ctx.createGain();
    ciPulse.gain.value = 0.5;
    this.lfo(71, 0.42, ciPulse.gain, 0.5);
    this.lfo(0.37, 0.08, ciPulse.gain, 0.5);
    this.cicadaGain = ctx.createGain();
    this.cicadaGain.gain.value = 0;
    this.whiteSource(0.4).connect(this.cicadaBP).connect(ciPulse).connect(this.cicadaGain).connect(this.insectsBus);

    // 林间细微昆虫
    const fiBP = ctx.createBiquadFilter();
    fiBP.type = 'bandpass';
    fiBP.frequency.value = 6800;
    fiBP.Q.value = 2.0;
    this.forestInsectGain = ctx.createGain();
    this.forestInsectGain.gain.value = 0.005;
    this.noiseSource(2.9).connect(fiBP).connect(this.forestInsectGain).connect(this.insectsBus);
  }

  private buildRain(ctx: AudioContext) {
    // 雨幕
    const hp = ctx.createBiquadFilter();
    hp.type = 'highpass';
    hp.frequency.value = 1100;
    this.rainLP = ctx.createBiquadFilter();
    this.rainLP.type = 'lowpass';
    this.rainLP.frequency.value = 5600;
    this.rainGain = ctx.createGain();
    this.rainGain.gain.value = 0;
    this.noiseSource(0.7).connect(hp).connect(this.rainLP).connect(this.rainGain).connect(this.rainBus);

    // 雨打枝叶的沙沙声
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1300;
    bp.Q.value = 0.5;
    this.rainFolGain = ctx.createGain();
    this.rainFolGain.gain.value = 0;
    this.whiteSource(1.1).connect(bp).connect(this.rainFolGain).connect(this.rainBus);
  }

  private buildVoicePools(ctx: AudioContext) {
    // 一次性空间声部（鸟鸣 / 随机事件）：input → lpf(距离/遮挡感) → HRTF panner → oneShotBus
    for (let i = 0; i < 8; i++) {
      const input = ctx.createGain();
      input.gain.value = 0;
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 16000;
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 8;
      panner.maxDistance = 260;
      panner.rolloffFactor = 0.7;
      input.connect(lpf).connect(panner).connect(this.oneShotBus);
      this.voices.push({ input, lpf, panner, inUse: false, freeAt: 0, species: null, variant: -1 });
    }
    // 脚步声部（听者自身，非空间化，仅轻微左右交替）
    for (let i = 0; i < 4; i++) {
      const input = ctx.createGain();
      input.gain.value = 0;
      const pan = ctx.createStereoPanner();
      pan.pan.value = 0;
      input.connect(pan).connect(this.stepsBus);
      this.stepVoices.push({ input, pan, inUse: false, freeAt: 0 });
    }
    // 雨滴 tick 声部
    for (let i = 0; i < 4; i++) {
      const input = ctx.createGain();
      input.gain.value = 0;
      const pan = ctx.createStereoPanner();
      pan.pan.value = 0;
      input.connect(pan).connect(this.rainBus);
      this.dropVoices.push({ input, pan, inUse: false, freeAt: 0 });
    }
  }

  private buildFalls(ctx: AudioContext) {
    const { x, y, z } = this.fallsPos;
    const master = this.master!;
    const specs: { kind: FallsLayer['kind']; ref: number; rolloff: number; max: number; base: number; rate: number }[] = [
      { kind: 'far', ref: 18, rolloff: 0.9, max: 300, base: 0.55, rate: 0.13 },
      { kind: 'mid', ref: 8.5, rolloff: 1.1, max: 190, base: 0.5, rate: 0.19 },
      { kind: 'near', ref: 3.2, rolloff: 1.45, max: 90, base: 0.4, rate: 0.27 },
    ];
    for (const sp of specs) {
      const src = this.noiseSource(sp.kind === 'far' ? 0.3 : sp.kind === 'mid' ? 1.4 : 2.5);
      let tail: AudioNode = src;
      const mkF = (type: BiquadFilterType, freq: number, q: number) => {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.frequency.value = freq;
        f.Q.value = q;
        tail.connect(f);
        tail = f;
        return f;
      };
      if (sp.kind === 'far') {
        mkF('lowpass', 240, 0.4);
        mkF('lowpass', 520, 0.5);
      } else if (sp.kind === 'mid') {
        mkF('bandpass', 620, 0.55);
        mkF('lowpass', 2300, 0.45);
      } else {
        mkF('highpass', 700, 0.5);
        mkF('bandpass', 2100, 0.6);
        mkF('lowpass', 7600, 0.45);
      }
      const gain = ctx.createGain();
      gain.gain.value = sp.base;
      // 缓慢呼吸感
      this.lfo(sp.rate, sp.base * 0.16, gain.gain, sp.base);
      tail.connect(gain);
      let splashGain: GainNode | null = null;
      if (sp.kind === 'near') {
        // 近处水花细节：白噪高频嘶声
        const ws = this.whiteSource(0.9);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 3200;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 4300;
        bp.Q.value = 0.7;
        splashGain = ctx.createGain();
        splashGain.gain.value = 0;
        ws.connect(hp).connect(bp).connect(splashGain).connect(gain);
      }
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 16000;
      const panner = ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = sp.ref;
      panner.maxDistance = sp.max;
      panner.rolloffFactor = sp.rolloff;
      panner.positionX.value = x;
      panner.positionY.value = y;
      panner.positionZ.value = z;
      gain.connect(lpf).connect(panner).connect(master);
      this.fallsLayers.push({ kind: sp.kind, gain, lpf, panner, base: sp.base, ref: sp.ref, rolloff: sp.rolloff, splashGain, occludedGain: 1 });
    }
  }

  private buildRiverSegments(ctx: AudioContext) {
    const segT = [0.035, 0.11, 0.19, 0.28, 0.38, 0.49, 0.6, 0.71, 0.82, 0.92];
    let rifflesLeft = 3;
    for (let i = 0; i < segT.length; i++) {
      const t = segT[i];
      const s = river.sample(t);
      const shallow = s.d < 1.35;
      const deep = s.d > 2.1;
      const base = 0.085 + 0.045 * clamp(s.w / 6, 0, 1.5) + 0.03 * clamp(s.d / 2.6, 0, 1);
      const src = this.noiseSource((i * 0.37) % 4);
      let tail: AudioNode = src;
      const mkF = (type: BiquadFilterType, freq: number, q: number) => {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.frequency.value = freq;
        f.Q.value = q;
        tail.connect(f);
        tail = f;
        return f;
      };
      mkF('highpass', shallow ? 420 : 240, 0.5);
      mkF('bandpass', shallow ? 1500 : deep ? 520 : 900, shallow ? 1.05 : 0.75);
      mkF('lowpass', shallow ? 5400 : deep ? 1900 : 3100, 0.5);
      const pulse = ctx.createGain();
      pulse.gain.value = 0.82;
      this.lfo(0.17 + hash1(t * 17.3) * 0.3, 0.2, pulse.gain, 0.82);
      tail.connect(pulse);
      const gain = ctx.createGain();
      gain.gain.value = base;
      pulse.connect(gain);
      let riffleGain: GainNode | null = null;
      if (shallow && rifflesLeft > 0) {
        // 浅滩礁石起泡 / 撞击声：中高频噪声 + 较快 AM
        rifflesLeft--;
        const ws = this.whiteSource(0.2 + i * 0.17);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1900;
        bp.Q.value = 1.25;
        const am = ctx.createGain();
        am.gain.value = 0.5;
        this.lfo(2.3 + hash1(t * 31.7) * 1.8, 0.45, am.gain, 0.5);
        riffleGain = ctx.createGain();
        riffleGain.gain.value = 0.045;
        ws.connect(bp).connect(am).connect(riffleGain).connect(gain);
      }
      const lpf = ctx.createBiquadFilter();
      lpf.type = 'lowpass';
      lpf.frequency.value = 16000;
      const panner = ctx.createPanner();
      panner.panningModel = 'equalpower';
      panner.distanceModel = 'inverse';
      panner.refDistance = shallow ? 5.5 : 7.5;
      panner.maxDistance = 130;
      panner.rolloffFactor = 1.25;
      panner.positionX.value = s.x;
      panner.positionY.value = s.y + 0.2;
      panner.positionZ.value = s.z;
      gain.connect(lpf).connect(panner).connect(this.riverBus);
      this.riverSegs.push({
        x: s.x,
        y: s.y + 0.2,
        z: s.z,
        t,
        shallow,
        deep,
        base,
        gain,
        lpf,
        panner,
        occl: 0,
        dist2: 1e9,
        ref: shallow ? 5.5 : 7.5,
        rolloff: 1.25,
        riffleGain,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 时间 / 静音 / 兼容接口
  // -------------------------------------------------------------------------
  setTimeOfDay(id: TimeOfDay) {
    this.timeOfDay = id;
    this.applyTimeOfDay();
  }

  private applyTimeOfDay() {
    if (!this.ctx || !this.started) return;
    // 时段切换后立即让环境层参数在下一帧重新平滑到新目标
    this.envTimer = 0;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.ctx && this.master) {
      const t = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(Math.max(0, t - 0.05));
      this.master.gain.setTargetAtTime(muted ? 0 : this.masterVolume, Math.max(0, t), 0.25);
    }
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /**
   * 旧版接口（兼容保留）：由主循环在尚未接入 `update()` 时调用。
   * 接入 `update()` 后以 EnvironmentController 的 fallsProximity 为准。
   */
  updateProximity(riverProximity: number, waterfallProximity: number, nowSeconds: number) {
    this.legacyRiver = clamp(riverProximity, 0, 1);
    this.legacyFall = clamp(waterfallProximity, 0, 1);
    if (nowSeconds - this.lastLegacyUpdate < 0.12) return;
    this.lastLegacyUpdate = nowSeconds;
    // 兼容路径下把邻近度换算成 0..1 的强度，在 updateEnvAudio 里生效
    this.legacyRiverGain = 0.012 + Math.pow(this.legacyRiver, 1.25) * 0.238;
    this.legacyFallGain = 0.004 + Math.pow(this.legacyFall, 1.35) * 0.444;
  }

  // -------------------------------------------------------------------------
  // 每帧更新（核心）
  // -------------------------------------------------------------------------
  update(dt: number, elapsed: number, info: AudioFrameInfo): void {
    if (!(dt > 0)) dt = 0.016;
    const env = info.env;
    this.hasEnv = true;
    this.usingEnv = true;
    this.windStrength = env.wind.strength;
    this.windGust = env.wind.gust;
    this.rainAmt = env.weather.rain;
    this.wetness = env.weather.wetness;
    this.cloudAmt = env.weather.cloudCover;
    this.mWeather = env.weather.kind;
    this.envFallsProx = env.fallsProximity;
    this.envRegionWind = env.regionWind;
    this.mpX = info.playerX;
    this.mpY = info.playerY;
    this.mpZ = info.playerZ;
    this.mSpeed = info.speed;
    this.mInWater = info.inWater;
    this.mDepth = info.waterDepth;
    this.mRegion = info.region;
    this.lx = info.listenerX;
    this.ly = info.listenerY;
    this.lz = info.listenerZ;

    const ctx = this.ctx;
    if (!ctx || !this.started) return;
    const t = ctx.currentTime;

    // 听者跟随相机（约 30Hz 更新即可，避免每帧大量自动化事件）
    this.listenerTimer -= dt;
    if (this.listenerTimer <= 0) {
      this.listenerTimer = 0.033;
      this.applyListener(info, t);
    }

    // 脚步与入水
    this.updateFootsteps(dt, info, t);

    // 环境层参数（10Hz）
    this.envTimer -= dt;
    if (this.envTimer <= 0) {
      this.envTimer = 0.1;
      this.updateEnvAudio(elapsed);
    }

    // 遮挡检测（~6.7Hz）
    this.occlTimer -= dt;
    if (this.occlTimer <= 0) {
      this.occlTimer = 0.15;
      this.updateOcclusion();
    }

    // 调度器
    this.birdTimer -= dt;
    if (this.birdTimer <= 0) this.birdTimer = this.scheduleBirds(t);
    this.eventTimer -= dt;
    if (this.eventTimer <= 0) this.eventTimer = this.scheduleEvent(t);
    this.dropTimer -= dt;
    if (this.dropTimer <= 0) this.dropTimer = this.tickRainDrops(t);

    // 回收到期声部
    this.reclaimVoices(t);
  }

  private applyListener(info: AudioFrameInfo, t: number) {
    const ctx = this.ctx!;
    const L = ctx.listener;
    const f = 0.04;
    glide(L.positionX, info.listenerX, t, f);
    glide(L.positionY, info.listenerY, t, f);
    glide(L.positionZ, info.listenerZ, t, f);
    glide(L.forwardX, info.forwardX, t, f);
    glide(L.forwardY, info.forwardY, t, f);
    glide(L.forwardZ, info.forwardZ, t, f);
    glide(L.upX, info.upX, t, 0.08);
    glide(L.upY, info.upY, t, 0.08);
    glide(L.upZ, info.upZ, t, 0.08);
  }

  /** 环境持续层参数平滑（10Hz 调用） */
  private updateEnvAudio(elapsed: number) {
    const ctx = this.ctx;
    if (!ctx || !this.started) return;
    const t = ctx.currentTime;
    const tod = this.timeOfDay;
    const wind = this.windStrength;
    const gust = this.windGust;
    const rain = this.rainAmt;
    const region = this.mRegion;
    const windTod = tod === 'dawn' ? 1.0 : tod === 'noon' ? 0.85 : 1.08;
    const slow = 0.5 + 0.07 * Math.sin(elapsed * 0.37);

    // ---- 风 / 树叶摩擦 / 底噪 ----
    const gWind = (0.04 + 0.1 * Math.pow(wind, 1.25) + gust * 0.055) * windTod * (1 - rain * 0.1);
    glide(this.windGain.gain, gWind, t, slow);
    glide(this.windBP.frequency, 320 + wind * 170, t, slow);
    glide(this.windLP.frequency, 900 + wind * 2000 + gust * 900, t, slow);
    const gGust = (0.015 + wind * wind * 0.045 + gust * 0.075) * windTod;
    glide(this.windGustGain.gain, gGust, t, 0.35);
    glide(this.windGustLP.frequency, 2300 + gust * 2200 + wind * 600, t, 0.35);
    const gRustle = (0.007 + gust * 0.06 + Math.max(0, wind - 0.42) * 0.065) * windTod * (1 + 0.18 * Math.sin(elapsed * 0.7 + 1.3));
    glide(this.rustleGain.gain, gRustle, t, 0.35);
    glide(this.rustleBP.frequency, 3000 + wind * 700 + gust * 500, t, 0.4);
    glide(this.floorGain.gain, 0.02 + 0.004 * Math.sin(elapsed * 0.13), t, 1.2);

    // ---- 昆虫 ----
    const weatherMul = (1 - rain * 0.85) * (1 - clamp((wind - 0.9) * 0.6, 0, 0.4));
    const regCricket = region === 'jungle' ? 1.25 : region === 'meadow' ? 1.1 : region === 'falls' ? 0.75 : region === 'valley' ? 0.8 : 1;
    const crTod = tod === 'dusk' ? 0.06 : tod === 'dawn' ? 0.02 : 0.003;
    const gCricket = crTod * regCricket * weatherMul * (1 + 0.15 * Math.sin(elapsed * 0.21));
    glide(this.cricketGain.gain, gCricket, t, 1.1);
    const ciTod = tod === 'noon' ? 0.028 : tod === 'dawn' ? 0.005 : 0.0;
    const regCicada = region === 'jungle' ? 1.3 : region === 'deep' ? 1.05 : region === 'meadow' ? 0.85 : region === 'valley' ? 0.9 : 0.6;
    const gCicada = ciTod * regCicada * weatherMul;
    glide(this.cicadaGain.gain, gCicada, t, 1.3);
    glide(this.cicadaBP.frequency, 5100 + 600 * Math.sin(elapsed * 0.07) + (1 - rain) * 400, t, 0.6);
    const fiTod = tod === 'dusk' ? 0.007 : tod === 'dawn' ? 0.006 : 0.0045;
    glide(this.forestInsectGain.gain, fiTod * (1 - rain * 0.5) * (region === 'jungle' ? 1.2 : 1), t, 1.2);

    // ---- 雨 ----
    const r = clamp(rain, 0, 1);
    glide(this.rainGain.gain, 0.15 * Math.pow(r, 1.15), t, 0.8);
    glide(this.rainLP.frequency, 4600 + r * 2200, t, 0.8);
    glide(this.rainFolGain.gain, 0.055 * r, t, 0.8);

    // ---- 瀑布三层 ----
    const fp = this.hasEnv ? this.envFallsProx : this.legacyFall;
    const dFalls = Math.hypot(this.lx - this.fallsPos.x, this.ly - this.fallsPos.y, this.lz - this.fallsPos.z);
    let fallOut = 0;
    for (const layer of this.fallsLayers) {
      let g: number;
      if (layer.kind === 'far') g = layer.base * (0.92 + 0.08 * fp);
      else if (layer.kind === 'mid') g = layer.base * (0.68 + 0.5 * fp) * (1 + r * 0.08);
      else g = layer.base * (0.14 + 0.86 * Math.pow(fp, 1.25)) * (1 + r * 0.12);
      g *= layer.occludedGain;
      glide(layer.gain.gain, g, t, 0.45);
      if (layer.splashGain) glide(layer.splashGain.gain, (0.25 + 0.55 * fp) * Math.pow(fp, 1.1) * (1 + r * 0.18), t, 0.45);
      // 遮挡低通：被地形挡住时只保留 1.1kHz 左右的闷声
      const cut = 16000 * Math.pow(0.07, clamp(this.occFalls, 0, 1));
      glide(layer.lpf.frequency, cut, t, 0.3);
      // 估算听者处的实际声级（含 PannerNode 距离衰减），供 HUD / 调试 / 测试使用
      const att = dFalls <= layer.ref ? 1 : layer.ref / (layer.ref + layer.rolloff * (dFalls - layer.ref));
      fallOut += g * att;
    }

    // ---- 河流分段（兼容旧接口下按 river 邻近度缩放） ----
    const riverScale = this.hasEnv ? 1.0 : clamp(0.25 + (this.legacyRiverGain / 0.25) * 0.9, 0, 1.25);
    let riverSum = 0;
    for (const seg of this.riverSegs) {
      const g = seg.base * (1 - 0.5 * seg.occl) * riverScale;
      glide(seg.gain.gain, g, t, 0.4);
      glide(seg.lpf.frequency, 16000 * Math.pow(0.08, clamp(seg.occl, 0, 1)), t, 0.3);
      const d = Math.sqrt((seg.x - this.lx) * (seg.x - this.lx) + (seg.y - this.ly) * (seg.y - this.ly) + (seg.z - this.lz) * (seg.z - this.lz));
      const att = d <= seg.ref ? 1 : seg.ref / (seg.ref + seg.rolloff * (d - seg.ref));
      riverSum += g * att;
    }

    this.lv.wind = gWind + gGust;
    this.lv.ambience = 0.022;
    this.lv.rain = 0.15 * Math.pow(r, 1.15) + 0.055 * r;
    this.lv.crickets = gCricket;
    this.lv.cicada = gCicada;
    this.lv.waterfall = fallOut;
    this.lv.river = riverSum;
    this.lv.birds = this.activeBirdVoices();
  }

  /** 地形遮挡：听者 → 声源连线采样 7 点，若地形高于连线 +0.4m 记为被遮挡 */
  private computeOcclusion(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
    let blocked = 0;
    const n = 6;
    for (let i = 1; i <= n; i++) {
      const f = i / (n + 1);
      const x = ax + (bx - ax) * f;
      const y = ay + (by - ay) * f;
      const z = az + (bz - az) * f;
      if (heightAt(x, z) > y + 0.4) blocked++;
    }
    return blocked / n;
  }

  /** 遮挡更新（~6.7Hz）：瀑布 + 95m 内的河段（每段 6 次 heightAt 采样） */
  private updateOcclusion() {
    if (!this.ctx || !this.started) return;
    // 瀑布
    const fTarget = this.computeOcclusion(this.lx, this.ly, this.lz, this.fallsPos.x, this.fallsPos.y, this.fallsPos.z);
    this.occFallsTarget = fTarget;
    this.occFalls += (fTarget - this.occFalls) * 0.35;
    if (this.occFalls < 0.004) this.occFalls = 0;
    for (const layer of this.fallsLayers) {
      layer.occludedGain = 1 - 0.48 * this.occFalls;
    }
    // 河段：只对 95m 以内的河段做遮挡射线检测
    let minOccl = 0;
    let minD2 = 1e9;
    for (const seg of this.riverSegs) {
      const dx = seg.x - this.lx;
      const dz = seg.z - this.lz;
      seg.dist2 = dx * dx + dz * dz;
    }
    for (const seg of this.riverSegs) {
      let target = 0;
      if (seg.dist2 < 95 * 95) {
        target = this.computeOcclusion(this.lx, this.ly, this.lz, seg.x, seg.y, seg.z);
      }
      seg.occl += (target - seg.occl) * 0.35;
      if (seg.occl < 0.004) seg.occl = 0;
      if (seg.dist2 < minD2) {
        minD2 = seg.dist2;
        minOccl = seg.occl;
      }
    }
    this.occRiverMin = minOccl;
  }

  // -------------------------------------------------------------------------
  // 声部池
  // -------------------------------------------------------------------------
  private reclaimVoices(t: number) {
    for (const v of this.voices) {
      if (v.inUse && v.freeAt <= t) {
        v.inUse = false;
        v.input.gain.cancelScheduledValues(Math.max(0, t - 0.02));
        v.input.gain.setValueAtTime(0, t);
        if (v.species) {
          v.species.variantBusy[v.variant] = false;
          v.species = null;
          v.variant = -1;
        }
      }
    }
    for (const v of this.stepVoices) {
      if (v.inUse && v.freeAt <= t) {
        v.inUse = false;
        v.input.gain.cancelScheduledValues(Math.max(0, t - 0.02));
        v.input.gain.setValueAtTime(0, t);
      }
    }
    for (const v of this.dropVoices) {
      if (v.inUse && v.freeAt <= t) {
        v.inUse = false;
        v.input.gain.cancelScheduledValues(Math.max(0, t - 0.02));
        v.input.gain.setValueAtTime(0, t);
      }
    }
  }

  private activeOneShot(): number {
    let n = 0;
    for (const v of this.voices) if (v.inUse) n++;
    return n;
  }

  private activeBirdVoices(): number {
    let n = 0;
    for (const v of this.voices) if (v.inUse && v.species) n++;
    return n;
  }

  private acquireVoice(x: number, y: number, z: number, t: number): OneShotVoice | null {
    for (const v of this.voices) {
      if (!v.inUse) {
        v.inUse = true;
        v.freeAt = t + 1.5;
        v.species = null;
        v.variant = -1;
        v.input.gain.cancelScheduledValues(Math.max(0, t - 0.02));
        v.input.gain.setValueAtTime(1, t);
        v.panner.positionX.setValueAtTime(x, t);
        v.panner.positionY.setValueAtTime(y, t);
        v.panner.positionZ.setValueAtTime(z, t);
        v.lpf.frequency.setValueAtTime(16000, t);
        return v;
      }
    }
    return null;
  }

  private acquireStep(t: number, hold: number): StepVoice | null {
    for (const v of this.stepVoices) {
      if (!v.inUse) {
        v.inUse = true;
        v.freeAt = t + hold;
        v.input.gain.cancelScheduledValues(Math.max(0, t - 0.02));
        v.input.gain.setValueAtTime(1, t);
        return v;
      }
    }
    return null;
  }

  private acquireDrop(t: number): DropVoice | null {
    for (const v of this.dropVoices) {
      if (!v.inUse) {
        v.inUse = true;
        v.freeAt = t + 0.12;
        v.input.gain.cancelScheduledValues(Math.max(0, t - 0.02));
        v.input.gain.setValueAtTime(1, t);
        return v;
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // 基础合成器
  // -------------------------------------------------------------------------

  /** 单音振荡器（可选三段滑音 / 颤音），返回结束时间 */
  private startTone(
    dest: AudioNode,
    t0: number,
    dur: number,
    f0: number,
    f1: number,
    type: OscillatorType,
    vol: number,
    attack = 0.01,
    vibHz = 0,
    vibDepth = 0,
    f2?: number,
  ): number {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = type;
    const fa = Math.max(40, f0);
    const fb = Math.max(40, f1);
    osc.frequency.setValueAtTime(fa, t0);
    if (f2 !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(fb, t0 + dur * 0.55);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, f2), t0 + dur);
    } else if (Math.abs(f1 - f0) > 0.5) {
      osc.frequency.exponentialRampToValueAtTime(fb, t0 + dur);
    }
    if (vibHz > 0) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = vibHz;
      const lg = ctx.createGain();
      lg.gain.value = vibDepth;
      lfo.connect(lg).connect(osc.frequency);
      lfo.start(t0);
      lfo.stop(t0 + dur + 0.04);
      lfo.onended = () => {
        try {
          lfo.disconnect();
          lg.disconnect();
        } catch {
          /* noop */
        }
      };
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0003, vol), t0 + Math.min(attack, dur * 0.45));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(dest);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
    osc.onended = () => {
      try {
        osc.disconnect();
        g.disconnect();
      } catch {
        /* noop */
      }
    };
    return t0 + dur;
  }

  /** 快速颤音（trill）：单振荡器 + 频率 LFO */
  private startTrill(dest: AudioNode, t0: number, dur: number, f: number, rate: number, depth: number, vol: number) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = Math.max(60, f);
    const lfo = ctx.createOscillator();
    lfo.type = 'sine';
    lfo.frequency.value = rate;
    const lg = ctx.createGain();
    lg.gain.value = depth;
    lfo.connect(lg).connect(osc.frequency);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0003, vol), t0 + Math.min(0.03, dur * 0.3));
    g.gain.setValueAtTime(Math.max(0.0003, vol), t0 + Math.max(0.03, dur * 0.55));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(g).connect(dest);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
    lfo.start(t0);
    lfo.stop(t0 + dur + 0.04);
    osc.onended = () => {
      try {
        osc.disconnect();
        g.disconnect();
        lfo.disconnect();
        lg.disconnect();
      } catch {
        /* noop */
      }
    };
  }

  /** 粗粝鸣叫（鹦鹉 / 渡鸦）：锯齿波 + 带通 + 音高下滑 */
  private startSquawk(dest: AudioNode, t0: number, dur: number, f: number, vol: number, seed: number) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = 'sawtooth';
    const fa = Math.max(80, f * (1.15 + 0.2 * hash1(seed)));
    osc.frequency.setValueAtTime(fa, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(70, fa * (0.55 + 0.15 * hash1(seed + 3))), t0 + dur);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = clamp(f * 1.6, 300, 3400);
    bp.Q.value = 2.0;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0003, vol * 0.7), t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0003, vol * 0.45), t0 + dur * 0.55);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(bp).connect(g).connect(dest);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
    osc.onended = () => {
      try {
        osc.disconnect();
        bp.disconnect();
        g.disconnect();
      } catch {
        /* noop */
      }
    };
  }

  /** 蛙鸣 / 低沉的脉冲鸣叫：振荡器 + 带通 + 20~30Hz AM 脉冲 */
  private startCroak(dest: AudioNode, t0: number, dur: number, f: number, amHz: number, vol: number, tri: boolean) {
    const ctx = this.ctx!;
    const osc = ctx.createOscillator();
    osc.type = tri ? 'triangle' : 'sawtooth';
    const fa = Math.max(70, f);
    osc.frequency.setValueAtTime(fa, t0);
    osc.frequency.linearRampToValueAtTime(fa * 1.06, t0 + dur * 0.5);
    osc.frequency.linearRampToValueAtTime(fa * 0.94, t0 + dur);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = clamp(f * 1.5, 200, 1800);
    bp.Q.value = 1.4;
    const am = ctx.createGain();
    am.gain.value = 0.5;
    const lfo = ctx.createOscillator();
    lfo.frequency.value = amHz;
    const lg = ctx.createGain();
    lg.gain.value = 0.42;
    lfo.connect(lg).connect(am.gain);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0003, vol), t0 + 0.03);
    g.gain.setValueAtTime(Math.max(0.0003, vol), t0 + Math.max(0.04, dur * 0.65));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(bp).connect(am).connect(g).connect(dest);
    osc.start(t0);
    osc.stop(t0 + dur + 0.04);
    lfo.start(t0);
    lfo.stop(t0 + dur + 0.04);
    osc.onended = () => {
      try {
        osc.disconnect();
        bp.disconnect();
        am.disconnect();
        g.disconnect();
        lfo.disconnect();
        lg.disconnect();
      } catch {
        /* noop */
      }
    };
  }

  /** 带滤波与包络的噪声爆发；onended 自动断开临时节点 */
  private noiseBurst(
    dest: AudioNode,
    t0: number,
    dur: number,
    vol: number,
    type: BiquadFilterType,
    f0: number,
    f1: number,
    q: number,
    attack = 0.01,
    white = false,
  ) {
    const ctx = this.ctx!;
    const buf = white ? this.white! : this.pink!;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.loop = false;
    const flt = ctx.createBiquadFilter();
    flt.type = type;
    flt.Q.value = q;
    flt.frequency.setValueAtTime(Math.max(20, f0), t0);
    if (Math.abs(f1 - f0) > 0.5) flt.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0003, vol), t0 + Math.min(attack, dur * 0.5));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(flt).connect(g).connect(dest);
    const maxOff = Math.max(0.02, buf.duration - dur - 0.08);
    src.start(t0, Math.random() * maxOff, dur + 0.04);
    src.stop(t0 + dur + 0.05);
    src.onended = () => {
      try {
        src.disconnect();
        flt.disconnect();
        g.disconnect();
      } catch {
        /* noop */
      }
    };
  }

  // -------------------------------------------------------------------------
  // 脚步与入水
  // -------------------------------------------------------------------------
  private updateFootsteps(dt: number, info: AudioFrameInfo, t: number) {
    const dx = info.playerX - this.prevPx;
    const dz = info.playerZ - this.prevPz;
    const moved = Math.hypot(dx, dz);
    if (this.hasPrevPos && moved < 3) this.stepDist += moved;
    else this.stepDist = 0;
    this.prevPx = info.playerX;
    this.prevPz = info.playerZ;
    this.hasPrevPos = true;

    const sp = info.speed;
    // 入水瞬间：较大水花
    if (info.inWater && info.waterDepth > 0.1 && !this.wasInWater) {
      this.playSplash(info, t);
      this.stats.splashes++;
      this.stepDist = 0;
    }
    this.wasInWater = info.inWater;

    if (sp > 0.6) {
      const stride = 2.05 + 0.09 * Math.min(sp, 9.5); // 4.8m/s → ~0.52s/步；8.4m/s → ~0.33s/步
      if (this.stepDist >= stride) {
        this.stepDist -= stride;
        this.playFootstep(info, t);
      }
    } else {
      this.stepDist = Math.min(this.stepDist, 0.5);
    }
    void dt;
  }

  private playFootstep(info: AudioFrameInfo, t: number) {
    const g = classifyGround(info.playerX, info.playerZ, info.inWater, info.waterDepth, info.region, this.wetness);
    this.groundNow = g.type;
    this.stats.lastFoot = g.type;
    const voice = this.acquireStep(t, 0.5);
    if (!voice) return;
    const dest = voice.input;
    const vol = clamp(0.55 + info.speed / 9.5, 0.65, 1.15) * (g.type === 'water' ? 1.05 : 1);
    this.stepSide = -this.stepSide;
    voice.pan.pan.setValueAtTime(this.stepSide * 0.12 + (Math.random() - 0.5) * 0.1, t);
    const pitch = 0.92 + Math.random() * 0.16;
    const jitter = Math.random() * 0.12 - 0.06; // 变体抖动
    const tt = t + 0.008;

    switch (g.type) {
      case 'grass': {
        // 柔软踩草：中低频呼啸 + 轻微叶尖沙沙 + 极轻落地闷响
        this.noiseBurst(dest, tt, 0.12, 0.085 * vol, 'bandpass', (360 + jitter * 400) * pitch, 240 * pitch, 0.7, 0.012);
        this.noiseBurst(dest, tt + 0.004, 0.08, 0.022 * vol, 'highpass', 1800 * pitch, 1200 * pitch, 0.5, 0.012);
        this.startTone(dest, tt, 0.07, 92 * pitch, 60 * pitch, 'sine', 0.035 * vol, 0.006);
        break;
      }
      case 'tallgrass': {
        // 高草丛：先沙沙拨开、后拖长的草叶摩擦（高频更明显）
        this.noiseBurst(dest, tt, 0.06, 0.06 * vol, 'bandpass', 2600 * pitch, 3400 * pitch, 0.9, 0.02);
        this.noiseBurst(dest, tt + 0.055, 0.17, 0.075 * vol, 'bandpass', 3400 * pitch, 2000 * pitch, 0.8, 0.035);
        this.noiseBurst(dest, tt + 0.09, 0.13, 0.032 * vol, 'highpass', 4200, 3000, 0.5, 0.03);
        break;
      }
      case 'wetgrass': {
        // 湿润草地：低沉软草声 + 短促湿滑高频
        this.noiseBurst(dest, tt, 0.13, 0.09 * vol, 'bandpass', 480 * pitch, 300 * pitch, 0.65, 0.01);
        this.noiseBurst(dest, tt + 0.008, 0.075, 0.05 * vol, 'bandpass', 2100 * pitch, 1300 * pitch, 1.2, 0.008, true);
        this.noiseBurst(dest, tt + 0.03, 0.08, 0.02 * vol, 'highpass', 2600, 1800, 0.5, 0.012, true);
        this.startTone(dest, tt, 0.06, 82 * pitch, 55 * pitch, 'sine', 0.032 * vol, 0.006);
        break;
      }
      case 'dirt': {
        // 泥土地：低沉闷响 + 松软颗粒
        this.noiseBurst(dest, tt, 0.15, 0.11 * vol, 'lowpass', 300 * pitch, 180 * pitch, 0.8, 0.008);
        this.noiseBurst(dest, tt, 0.1, 0.045 * vol, 'bandpass', 160 * pitch, 120 * pitch, 1.0, 0.01);
        this.startTone(dest, tt, 0.1, 64 * pitch, 44 * pitch, 'sine', 0.06 * vol, 0.006);
        break;
      }
      case 'stone': {
        // 石头地：清脆短促的硬质敲击 + 二次回弹
        this.noiseBurst(dest, tt, 0.045, 0.09 * vol, 'bandpass', 2400 * pitch, 1700 * pitch, 2.0, 0.002, true);
        this.noiseBurst(dest, tt + 0.032, 0.035, 0.048 * vol, 'bandpass', 3100 * pitch, 2300 * pitch, 2.2, 0.002, true);
        this.noiseBurst(dest, tt, 0.03, 0.04 * vol, 'highpass', 3600 * pitch, 3600 * pitch, 0.7, 0.002, true);
        break;
      }
      case 'water':
      default: {
        // 浅水：水花 + 气泡 + 低频扑通；较深时更闷更沉
        const deep = g.depth > 0.35;
        this.noiseBurst(dest, tt, 0.27, 0.105 * vol, 'bandpass', 820 * pitch, 460 * pitch, 0.55, 0.02, true);
        this.noiseBurst(dest, tt + 0.03, 0.21, 0.058 * vol, 'highpass', 2400, 1300, 0.6, 0.03, true);
        this.startTone(dest, tt + 0.012, 0.09, 420 * pitch, 880 * pitch, 'sine', 0.032 * vol, 0.01);
        if (deep) this.startTone(dest, tt, 0.16, 120 * pitch, 58 * pitch, 'sine', 0.07 * vol, 0.01);
        else this.startTone(dest, tt, 0.1, 110 * pitch, 65 * pitch, 'sine', 0.04 * vol, 0.008);
        break;
      }
    }
    voice.freeAt = t + 0.5;
    this.stats.steps++;
  }

  private playSplash(info: AudioFrameInfo, t: number) {
    const voice = this.acquireStep(t, 0.9);
    if (!voice) return;
    const dest = voice.input;
    const vol = clamp(0.7 + info.speed / 12, 0.75, 1.2);
    voice.pan.pan.setValueAtTime((Math.random() - 0.5) * 0.16, t);
    const tt = t + 0.008;
    const p = 0.94 + Math.random() * 0.12;
    // 入水水花：宽带冲水 + 飞溅高频 + 低频扑通 + 气泡
    this.noiseBurst(dest, tt, 0.55, 0.16 * vol, 'bandpass', 650 * p, 360 * p, 0.55, 0.02);
    this.noiseBurst(dest, tt + 0.03, 0.34, 0.085 * vol, 'highpass', 2600 * p, 1200, 0.6, 0.03, true);
    this.startTone(dest, tt, 0.24, 130 * p, 52 * p, 'sine', 0.095 * vol, 0.012);
    this.startTone(dest, tt + 0.07, 0.1, 380 * p, 860 * p, 'sine', 0.035 * vol, 0.01);
    this.startTone(dest, tt + 0.16, 0.09, 520 * p, 980 * p, 'sine', 0.022 * vol, 0.01);
    voice.freeAt = t + 0.9;
  }

  // -------------------------------------------------------------------------
  // 鸟类调度与合成
  // -------------------------------------------------------------------------
  private pickSpecies(): BirdSpecies {
    const list = REGION_SPECIES[this.mRegion] || REGION_SPECIES.meadow;
    const tod = this.timeOfDay;
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      const sp = this.speciesById[list[i][0]];
      if (sp) total += list[i][1] * sp.tod[tod];
    }
    let r = Math.random() * total;
    for (let i = 0; i < list.length; i++) {
      const sp = this.speciesById[list[i][0]];
      if (!sp) continue;
      r -= list[i][1] * sp.tod[tod];
      if (r <= 0) return sp;
    }
    return this.speciesById.finch;
  }

  private scheduleBirds(now: number): number {
    const tod = this.timeOfDay;
    const baseP = tod === 'dawn' ? 0.7 : tod === 'noon' ? 0.42 : 0.12;
    const p = baseP * (1 - this.rainAmt * 0.8) * (1 - clamp((this.windStrength - 0.6) * 1.1, 0, 0.55));
    if (Math.random() < p) this.tryBirdCall(now, 0, 1);
    // 偶尔触发同一只鸟的连续短句（两段相隔 0.6~1.2s）
    else if (tod === 'dawn' && Math.random() < 0.14 * (1 - this.rainAmt)) this.tryBirdCall(now, 1, 0.8);
    const a = tod === 'dawn' ? 1.05 : tod === 'noon' ? 2.2 : 4.2;
    const b = tod === 'dawn' ? 3.2 : tod === 'noon' ? 5.4 : 10.0;
    return randRange(a, b) * (1 + this.rainAmt * 1.4);
  }

  /** 尝试发出一次鸟鸣（调用方已判定概率）；depth 用于避免递归 */
  private tryBirdCall(now: number, depth: number, volScale: number, forceSpecies?: BirdSpecies): boolean {
    if (this.activeBirdVoices() >= 3 || this.activeOneShot() >= 6) return false;
    const sp = forceSpecies ?? this.pickSpecies();
    if (now < sp.nextAt && !forceSpecies) return false;
    // 选择变体：避开上一次使用的变体、避开正在播放的变体、优先冷却结束的
    let vi = -1;
    let tries = 0;
    while (tries < 8) {
      const c = Math.floor(Math.random() * sp.variants.length);
      if (c !== sp.lastVariant && !sp.variantBusy[c] && now >= sp.variantReadyAt[c]) {
        vi = c;
        break;
      }
      tries++;
    }
    if (vi < 0) {
      for (let c = 0; c < sp.variants.length; c++) {
        if (!sp.variantBusy[c] && c !== sp.lastVariant) {
          vi = c;
          break;
        }
      }
    }
    if (vi < 0) return false;
    const far = Math.random() < 0.58;
    const dist = far ? randRange(24, 55) : randRange(8, 22);
    const ang = Math.random() * Math.PI * 2;
    const x = this.mpX + Math.cos(ang) * dist;
    const z = this.mpZ + Math.sin(ang) * dist;
    const y = this.mpY + randRange(2.5, 13);
    const ok = this.emitBirdCall(sp, vi, x, y, z, dist, now, volScale);
    // 连续短句
    if (ok && depth === 0 && Math.random() < (this.timeOfDay === 'dawn' ? 0.22 : 0.1)) {
      // 用另一个变体或同变体（若冷却允许）错开 0.5~1.0s 再叫一声
      const vi2 = (vi + 1 + Math.floor(Math.random() * (sp.variants.length - 1))) % sp.variants.length;
      if (!sp.variantBusy[vi2]) {
        window.setTimeout(() => {
          if (!this.ctx || !this.started) return;
          const t2 = this.ctx.currentTime;
          if (this.activeBirdVoices() < 3 && !sp.variantBusy[vi2]) {
            const ok2 = this.emitBirdCall(sp, vi2, x + randRange(-3, 3), y, z + randRange(-3, 3), dist, t2, volScale * 0.85);
            if (ok2) this.tryBirdCall(t2, 1, volScale);
          }
        }, Math.round(randRange(500, 1000)));
      }
    }
    return ok;
  }

  private emitBirdCall(sp: BirdSpecies, vi: number, x: number, y: number, z: number, dist: number, now: number, volScale: number): boolean {
    const voice = this.acquireVoice(x, y, z, now);
    if (!voice) return false;
    const v = sp.variants[vi];
    sp.variantBusy[vi] = true;
    sp.lastVariant = vi;
    sp.variantReadyAt[vi] = now + 3.5 + Math.random() * 3.0;
    sp.nextAt = now + randRange(0.6, 1.6);
    voice.species = sp;
    voice.variant = vi;
    const end = this.synthBirdCall(sp, v, voice, now, volScale, dist);
    voice.freeAt = end + 0.2;
    this.stats.birds++;
    this.stats.lastBird = sp.id;
    this.stats.lastBirdVariant = vi;
    const key = `${sp.id}:${vi}`;
    this.recentBirds.push(key);
    if (this.recentBirds.length > 10) this.recentBirds.shift();
    return true;
  }

  /** 合成一次鸟鸣，返回预计结束时间 */
  private synthBirdCall(sp: BirdSpecies, v: BirdVariant, voice: OneShotVoice, now: number, volScale: number, dist: number): number {
    const dest = voice.input;
    const baseVol = sp.vol * volScale * randRange(0.82, 1.12);
    const pitch = 1 + (Math.random() - 0.5) * 0.07;
    const f0 = v.f0 * pitch;
    const durScale = randRange(0.9, 1.1);
    // 距离越远高频越少（与 panner 距离衰减叠加形成远近感）
    const farK = clamp((dist - 6) / 50, 0, 1);
    voice.lpf.frequency.setValueAtTime(clamp(16000 * Math.pow(0.2, farK), 1600, 16000), now);
    let t = now + 0.02 + Math.random() * 0.05;
    switch (sp.timbre) {
      case 'pure': {
        for (let i = 0; i < v.notes; i++) {
          const f = f0 * (i % 2 === 0 ? 1 : v.ratio * (0.9 + 0.2 * hash1(v.seed + i * 2.1)));
          const vol = baseVol * (0.72 + 0.28 * hash1(v.seed + i * 3.3)) * (i === 0 ? 1 : 0.86);
          const dur = v.dur * durScale * (0.85 + 0.3 * hash1(v.seed + i * 5.7));
          t = this.startTone(dest, t, dur, f, f * (v.bend > 1.02 ? 1.22 : 0.8), v.tri ? 'triangle' : 'sine', vol, 0.006);
          t += v.gap * durScale;
        }
        break;
      }
      case 'flute': {
        let fPrev = f0;
        for (let i = 0; i < v.notes; i++) {
          const fNext = f0 * (0.8 + 0.38 * hash1(v.seed + i * 1.7 + 0.4)) * (i === v.notes - 1 ? v.ratio : 1);
          const dur = v.dur * durScale * (0.9 + 0.25 * hash1(v.seed + i * 2.9));
          const env = 0.72 + 0.28 * Math.sin(((i + 0.5) / Math.max(1, v.notes)) * Math.PI);
          t = this.startTone(dest, t, dur, fPrev, (fPrev + fNext) * 0.5, v.tri ? 'triangle' : 'sine', baseVol * env, 0.03, v.vib, fNext * 0.012, fNext);
          fPrev = fNext;
          t += v.gap * durScale;
        }
        break;
      }
      case 'reedy': {
        for (let i = 0; i < v.notes; i++) {
          const f = f0 * (1 - i * 0.07) * (0.95 + 0.1 * hash1(v.seed + i * 1.3));
          t = this.startTone(dest, t, v.dur * durScale, f, f * 0.9, 'triangle', baseVol * (0.82 + 0.18 * hash1(v.seed + i * 1.9)), 0.008, 0, 0, f * 1.08);
          t += v.gap * durScale;
        }
        break;
      }
      case 'trill': {
        for (let i = 0; i < v.notes; i++) {
          const dur = v.dur * durScale * (0.85 + 0.3 * hash1(v.seed + i * 3.1));
          const f = f0 * (1 - 0.05 * i);
          this.startTrill(dest, t, dur, f, (15 + 13 * hash1(v.seed + i * 1.9)) * pitch, f * 0.2, baseVol * 0.9);
          t += dur + v.gap * durScale;
        }
        break;
      }
      case 'squawk': {
        for (let i = 0; i < v.notes; i++) {
          const dur = v.dur * durScale * (0.85 + 0.3 * hash1(v.seed + i * 2.3));
          this.startSquawk(dest, t, dur, f0 * (1 - i * 0.1), baseVol, v.seed + i);
          t += dur + v.gap * durScale;
        }
        break;
      }
      case 'hoot': {
        for (let i = 0; i < v.notes; i++) {
          const dur = v.dur * durScale * (0.9 + 0.25 * hash1(v.seed + i * 4.1));
          const f = f0 * (0.96 + 0.08 * hash1(v.seed + i * 6.3));
          t = this.startTone(dest, t, dur, f, f * (i % 2 === 0 ? 1.05 : 0.93), 'sine', baseVol * (0.85 + 0.15 * Math.min(1, i * 0.25)), 0.07);
          t += v.gap * durScale;
        }
        break;
      }
      case 'croak': {
        for (let i = 0; i < v.notes; i++) {
          const dur = v.dur * durScale * (0.88 + 0.24 * hash1(v.seed + i * 2.7));
          this.startCroak(dest, t, dur, f0 * (0.93 + 0.14 * hash1(v.seed + i * 3.9)), (18 + 12 * hash1(v.seed + 1.3)) * pitch, baseVol * 0.95, v.tri);
          t += dur + v.gap * durScale;
        }
        break;
      }
      case 'drum':
      default: {
        for (let i = 0; i < v.notes; i++) {
          const k = i / Math.max(1, v.notes);
          const vol = baseVol * (0.5 + 0.5 * Math.sin(Math.PI * Math.min(1, k * 1.15 + 0.1)));
          this.noiseBurst(dest, t, 0.024 + v.dur * 0.3, vol * 1.5, 'bandpass', v.f0 * (0.85 + 0.3 * k) * pitch, v.f0 * 0.9, 1.6, 0.002, true);
          t += v.gap * durScale * (0.9 + 0.2 * hash1(v.seed + i * 1.1));
        }
        break;
      }
    }
    return t + 0.2;
  }

  // -------------------------------------------------------------------------
  // 随机自然事件调度
  // -------------------------------------------------------------------------
  private scheduleEvent(now: number): number {
    const region = this.mRegion;
    const tod = this.timeOfDay;
    const wForest = region === 'deep' || region === 'jungle' || region === 'ancient' ? 1 : 0;
    const wWet = region === 'river' || region === 'falls' || region === 'jungle' ? 1 : 0;
    const weights: [EventType, number][] = [
      ['branch', (0.8 + (this.windStrength > 0.62 ? 0.9 : 0) + wForest * 0.5) * (this.cloudAmt > 0.5 ? 1.2 : 1)],
      ['leaves', 0.8 + this.windGust * 1.4 + (this.windStrength > 0.7 ? 0.6 : 0)],
      ['wing', (tod === 'noon' ? 1.0 : tod === 'dawn' ? 1.1 : 0.35) * (region === 'meadow' || region === 'jungle' ? 1.3 : 0.7) * (1 - this.rainAmt * 0.7)],
      ['animal', (0.6 + wForest * 0.7) * (this.rainAmt > 0.5 ? 0.5 : 1)],
      ['flock', (tod === 'dawn' ? 1.2 : tod === 'noon' ? 0.5 : 0.12) * (1 - this.rainAmt * 0.8) * (region === 'meadow' || region === 'valley' ? 1.3 : 0.7)],
      ['frog', (0.35 + wWet * 1.0) * (tod === 'dusk' ? 1.5 : tod === 'noon' ? 0.9 : 1.0) * (1 - this.rainAmt * 0.4)],
    ];
    let total = 0;
    const full = this.activeOneShot() >= 6;
    for (const [type, w0] of weights) {
      let w = w0;
      if (now < this.nextEventAt[type] || full) w = 0;
      if (type === this.lastEvent) w *= 0.22; // 避免连续重复同类事件
      total += w;
    }
    let interval = randRange(5.0, 10.5) * (this.rainAmt > 0.5 ? 0.85 : 1);
    if (total <= 0) return interval;
    let r = Math.random() * total;
    let chosen: EventType = 'leaves';
    let wSum = 0;
    for (const [type, w0] of weights) {
      let w = w0;
      if (now < this.nextEventAt[type] || full) w = 0;
      if (type === this.lastEvent) w *= 0.22;
      wSum += w;
      if (r <= wSum) {
        chosen = type;
        break;
      }
    }
    const ok = this.execEvent(chosen, now);
    if (ok) {
      this.lastEvent = chosen;
      this.stats.lastEvent = chosen;
      this.nextEventAt[chosen] = now + (chosen === 'flock' ? 26 : chosen === 'branch' ? 15 : 9) + Math.random() * 8;
      // 事件发生后稍微拉长下一次间隔，避免事件扎堆
      interval = randRange(6.0, 11.5);
    }
    return interval;
  }

  private execEvent(type: EventType, now: number): boolean {
    switch (type) {
      case 'branch':
        return this.execBranch(now);
      case 'leaves':
        return this.execLeaves(now);
      case 'wing':
        return this.execWing(now);
      case 'animal':
        return this.execAnimal(now);
      case 'flock':
        return this.execFlock(now);
      case 'frog':
        return this.execFrog(now);
      default:
        return false;
    }
  }

  /** 树枝断裂：高频脆裂 + 低频闷响 + 碎屑散落 */
  private execBranch(now: number): boolean {
    const dist = randRange(7, 18);
    const ang = Math.random() * Math.PI * 2;
    const x = this.mpX + Math.cos(ang) * dist;
    const z = this.mpZ + Math.sin(ang) * dist;
    const y = this.mpY + randRange(3, 9);
    const voice = this.acquireVoice(x, y, z, now);
    if (!voice) return false;
    voice.lpf.frequency.setValueAtTime(clamp(14000 * Math.pow(0.4, (dist - 6) / 30), 2200, 14000), now);
    const dest = voice.input;
    const clicks = 2 + Math.floor(Math.random() * 3);
    let t = now + 0.02;
    const p = 0.9 + Math.random() * 0.25;
    for (let i = 0; i < clicks; i++) {
      this.noiseBurst(dest, t, 0.03 + Math.random() * 0.03, 0.12 * (i === 0 ? 1 : 0.6 + Math.random() * 0.4), 'bandpass', (1800 + Math.random() * 900) * p, 1100 * p, 2.2, 0.002, true);
      this.startTone(dest, t, 0.1, 95 * p, 55 * p, 'sine', 0.075 * (i === 0 ? 1 : 0.5), 0.004);
      t += 0.045 + Math.random() * 0.07;
    }
    // 碎枝落叶
    this.noiseBurst(dest, t + 0.05, 0.35, 0.04, 'bandpass', 1500, 700, 0.8, 0.06);
    voice.freeAt = t + 0.6;
    this.stats.events++;
    return true;
  }

  /** 落叶 / 枝叶沙沙：柔和扫频噪声 */
  private execLeaves(now: number): boolean {
    const dist = randRange(3, 8);
    const ang = Math.random() * Math.PI * 2;
    const x = this.mpX + Math.cos(ang) * dist;
    const z = this.mpZ + Math.sin(ang) * dist;
    const y = this.mpY + randRange(0.5, 4);
    const voice = this.acquireVoice(x, y, z, now);
    if (!voice) return false;
    voice.lpf.frequency.setValueAtTime(12000, now);
    const dest = voice.input;
    const p = 0.85 + Math.random() * 0.3;
    this.noiseBurst(dest, now + 0.02, 0.55 + Math.random() * 0.35, 0.05, 'bandpass', 1500 * p, 520 * p, 0.8, 0.12);
    this.noiseBurst(dest, now + 0.12, 0.4, 0.03, 'highpass', 2800 * p, 1600, 0.6, 0.1);
    voice.freeAt = now + 1.1;
    this.stats.events++;
    return true;
  }

  /** 翅膀拍动：上方一串低频呼啸，左右快速掠过 */
  private execWing(now: number): boolean {
    const dist = randRange(6, 12);
    const ang = Math.random() * Math.PI * 2;
    const x = this.mpX + Math.cos(ang) * dist;
    const z = this.mpZ + Math.sin(ang) * dist;
    const y = this.mpY + randRange(4, 9);
    const voice = this.acquireVoice(x, y, z, now);
    if (!voice) return false;
    voice.lpf.frequency.setValueAtTime(9000, now);
    const dest = voice.input;
    const flaps = 4 + Math.floor(Math.random() * 3);
    const gap = 0.085 + Math.random() * 0.035;
    const p = 0.85 + Math.random() * 0.3;
    let t = now + 0.02;
    for (let i = 0; i < flaps; i++) {
      const env = 0.55 + 0.45 * Math.sin(((i + 0.5) / flaps) * Math.PI);
      this.noiseBurst(dest, t, 0.075, 0.085 * env, 'bandpass', (430 + 80 * Math.sin(i * 1.3)) * p, 240 * p, 0.9, 0.012);
      t += gap;
    }
    // 拍翅的同时位置横向移动（每帧用 setValueAtTime 平滑不了，用若干阶跃点近似掠过）
    for (let i = 1; i <= 4; i++) {
      const f = i / 4;
      const a2 = ang + (f - 0.5) * 0.5;
      voice.panner.positionX.setValueAtTime(this.mpX + Math.cos(a2) * dist, now + f * flaps * gap);
      voice.panner.positionZ.setValueAtTime(this.mpZ + Math.sin(a2) * dist, now + f * flaps * gap);
    }
    voice.freeAt = now + flaps * gap + 0.25;
    this.stats.events++;
    return true;
  }

  /** 远处动物移动：低沉脚步 / 灌木拨动声，距离较远 */
  private execAnimal(now: number): boolean {
    const dist = randRange(16, 34);
    const ang = Math.random() * Math.PI * 2;
    const x = this.mpX + Math.cos(ang) * dist;
    const z = this.mpZ + Math.sin(ang) * dist;
    const y = this.mpY + 0.4;
    const voice = this.acquireVoice(x, y, z, now);
    if (!voice) return false;
    voice.lpf.frequency.setValueAtTime(clamp(7000 * Math.pow(0.4, (dist - 10) / 30), 1200, 7000), now);
    const dest = voice.input;
    const steps = 3 + Math.floor(Math.random() * 2);
    let t = now + 0.05;
    for (let i = 0; i < steps; i++) {
      this.noiseBurst(dest, t, 0.22, 0.075, 'lowpass', 330, 170, 0.8, 0.03);
      this.startTone(dest, t, 0.14, 62, 42, 'sine', 0.055, 0.02);
      this.noiseBurst(dest, t + 0.04, 0.16, 0.03, 'bandpass', 1100, 600, 0.8, 0.04);
      t += 0.26 + Math.random() * 0.1;
    }
    voice.freeAt = t + 0.3;
    this.stats.events++;
    return true;
  }

  /** 鸟群齐鸣：同种 3~4 只 staggered 短句 */
  private execFlock(now: number): boolean {
    if (this.activeBirdVoices() >= 3) return false;
    const sp = this.pickSpecies();
    if (sp.timbre === 'drum' || sp.timbre === 'croak') return false;
    const n = Math.min(3 - this.activeBirdVoices(), 2 + Math.floor(Math.random() * 2));
    if (n <= 0) return false;
    const baseAng = Math.random() * Math.PI * 2;
    let played = 0;
    for (let i = 0; i < n; i++) {
      const dist = randRange(18, 46);
      const ang = baseAng + randRange(-0.35, 0.35);
      const x = this.mpX + Math.cos(ang) * dist;
      const z = this.mpZ + Math.sin(ang) * dist;
      const y = this.mpY + randRange(4, 12);
      // 选变体：互不相同
      let vi = -1;
      for (let c = 0; c < sp.variants.length; c++) {
        if (!sp.variantBusy[c]) {
          vi = c;
          break;
        }
      }
      if (vi < 0) break;
      const ok = this.emitBirdCall(sp, vi, x, y, z, dist, now + i * randRange(0.12, 0.36), 0.8);
      if (ok) played++;
    }
    if (played > 0) {
      this.stats.events++;
      this.stats.flock++;
      this.stats.lastBird = sp.id;
      sp.nextAt = now + 2.0;
      return true;
    }
    return false;
  }

  /** 蛙鸣 / 林间低鸣（区域：河岸、瀑布、丛林） */
  private execFrog(now: number): boolean {
    if (this.activeBirdVoices() >= 3) return false;
    const sp = this.speciesById.treefrog;
    let vi = -1;
    for (let c = 0; c < sp.variants.length; c++) {
      if (!sp.variantBusy[c] && c !== sp.lastVariant) {
        vi = c;
        break;
      }
    }
    if (vi < 0) vi = 0;
    const dist = randRange(8, 20);
    const ang = Math.random() * Math.PI * 2;
    this.emitBirdCall(sp, vi, this.mpX + Math.cos(ang) * dist, this.mpY + 0.4, this.mpZ + Math.sin(ang) * dist, dist, now, 0.9);
    this.stats.events++;
    return true;
  }

  // -------------------------------------------------------------------------
  // 雨滴 tick
  // -------------------------------------------------------------------------
  private tickRainDrops(now: number): number {
    const rain = this.rainAmt;
    if (rain < 0.12) return 0.2;
    const rate = 2 + 15 * rain;
    const v = this.acquireDrop(now);
    if (v) {
      v.pan.pan.setValueAtTime((Math.random() - 0.5) * 1.7, now);
      const dest = v.input;
      const p = 0.8 + Math.random() * 0.5;
      this.noiseBurst(dest, now + 0.005, 0.022 + Math.random() * 0.012, 0.028 * rain, 'highpass', 2600 * p, 4200 * p, 0.8, 0.002, true);
      v.freeAt = now + 0.08;
      this.stats.rainTicks++;
    }
    return Math.max(0.025, -Math.log(1 - Math.random() * 0.92) / rate + 0.02);
  }

  // -------------------------------------------------------------------------
  // 调试 / 统计
  // -------------------------------------------------------------------------
  getState(): Record<string, number | string | boolean | null> {
    return {
      ready: this.started,
      muted: this.muted,
      timeOfDay: this.timeOfDay,
      weather: this.mWeather,
      region: this.mRegion,
      windStrength: +this.windStrength.toFixed(3),
      windGust: +this.windGust.toFixed(3),
      rain: +this.rainAmt.toFixed(3),
      wetness: +this.wetness.toFixed(3),
      fallsProx: +this.envFallsProx.toFixed(3),
      regionWind: +this.envRegionWind.toFixed(3),
      wind: +this.lv.wind.toFixed(4),
      river: +this.lv.river.toFixed(4),
      waterfall: +this.lv.waterfall.toFixed(4),
      rainLevel: +this.lv.rain.toFixed(4),
      crickets: +this.lv.crickets.toFixed(4),
      cicada: +this.lv.cicada.toFixed(4),
      ambience: +this.lv.ambience.toFixed(4),
      ground: this.groundNow,
      lastFoot: this.stats.lastFoot,
      steps: this.stats.steps,
      splashes: this.stats.splashes,
      birds: this.stats.birds,
      events: this.stats.events,
      flock: this.stats.flock,
      rainTicks: this.stats.rainTicks,
      lastEvent: this.stats.lastEvent,
      lastBird: this.stats.lastBird,
      lastBirdVariant: this.stats.lastBirdVariant,
      recentBirds: this.recentBirds.join(','),
      activeVoices: this.activeOneShot(),
      activeBirdVoices: this.activeBirdVoices(),
      fallsOcclusion: +this.occFalls.toFixed(3),
      riverOcclusion: +this.occRiverMin.toFixed(3),
      riverSegments: this.riverSegs.length,
      fallsLayers: this.fallsLayers.length,
      species: this.speciesList.length,
      usingEnv: this.hasEnv,
      legacyRiver: +this.legacyRiver.toFixed(3),
      legacyFall: +this.legacyFall.toFixed(3),
    };
  }

  getLevels(): AudioLevels & { river: number; waterfall: number; wind: number } {
    return {
      river: this.hasEnv ? this.lv.river : this.legacyRiverGain,
      waterfall: this.hasEnv ? this.lv.waterfall : this.legacyFallGain,
      wind: this.lv.wind,
      rain: this.lv.rain,
      birds: this.activeBirdVoices(),
      crickets: this.lv.crickets,
      cicada: this.lv.cicada,
      ambience: this.lv.ambience,
    };
  }

  dispose() {
    if (this.onVisibility) {
      document.removeEventListener('visibilitychange', this.onVisibility);
      this.onVisibility = null;
    }
    this.persistent.length = 0;
    this.fallsLayers.length = 0;
    this.riverSegs.length = 0;
    this.voices.length = 0;
    this.stepVoices.length = 0;
    this.dropVoices.length = 0;
    if (this.ctx) void this.ctx.close();
    this.ctx = null;
    this.started = false;
  }
}
