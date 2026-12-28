import { clamp, fbm, smoothstep } from '../core/noise';
import {
  WORLD,
  ANCIENT_TREE_POS,
  BIOME_INFO,
  WATERFALL,
  biomeWeights,
  cliffLineZ,
  poolMetric,
  river,
  type BiomeId,
} from '../world/config';
import { terrainSurfaceAt } from '../world/heightfield';
import { TIME_PRESETS, TIME_ORDER, type TimeOfDay } from '../world/sky';

export interface HudCallbacks {
  onEnter: () => void;
  onTime: (id: TimeOfDay) => void;
  onToggleMute: () => void;
}

/** 性能面板所需的一帧快照（由 main.ts 汇总） */
export interface PerfSnapshot {
  fps: number;
  frameMs: number;
  cpuUpdateMs: number;
  renderCpuMs: number;
  calls: number;
  triangles: number;
  gpuSupported: boolean;
  gpuEnabled: boolean;
  gpuTotalMs: number;
  gpuPasses: Record<string, { ms: number; ema: number }>;
  chunksVisible: number;
  chunksLoaded: number;
  chunksTotal: number;
  pendingBuilds: number;
  lod0: number;
  lod1: number;
  lod2: number;
  lodChunks0: number;
  lodChunks1: number;
  lodChunks2: number;
  waterBodies: number;
  waterMeshes: number;
  waterfallParts: number;
  particles: number;
  geometries: number;
  textures: number;
  programs: number;
  jsHeapMB: number;
  memMB: number;
  width: number;
  height: number;
  pixelRatio: number;
  weatherKind: string;
  windLevel: string;
  windStrength: number;
  windDir: number;
  windGust: number;
  rain: number;
  wetness: number;
  fallsProximity: number;
}

const MAP_RANGE = 235;
const MAP_SIZE = 208;

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`HUD 缺少元素 #${id}`);
  return el;
}

export class Hud {
  private loading = $('loading');
  private loadProgress = $('load-progress');
  private loadStage = $('load-stage');
  private loadPercent = $('load-percent');
  private loadTip = $('load-tip');
  private start = $('start');
  private startTitle = $('start-title');
  private startEyebrow = $('start-eyebrow');
  private startLead = $('start-lead');
  private startNote = $('start-note');
  private btnEnterLabel = $('btn-enter-label');
  private hud = $('hud');
  private regionCard = $('region-card');
  private regionName = $('region-name');
  private regionEn = $('region-en');
  private regionDesc = $('region-desc');
  private toast = $('toast');
  private coords = $('coords');
  private compassDir = $('compass-dir');
  private compassDeg = $('compass-deg');
  private statFps = $('stat-fps');
  private statDraw = $('stat-draw');
  private statFov = $('stat-fov');
  private btnAudio = $('btn-audio');
  private helpPanel = $('help-panel');
  private minimapCanvas = $('minimap') as HTMLCanvasElement;
  private minimapBase: HTMLCanvasElement | null = null;
  private perfPanel = $('perf-panel');
  private perfEls = {
    fps: $('perf-fps'),
    frame: $('perf-frame'),
    cpu: $('perf-cpu'),
    render: $('perf-render'),
    calls: $('perf-calls'),
    tris: $('perf-tris'),
    gpu: $('perf-gpu'),
    passes: $('perf-passes'),
    chunks: $('perf-chunks'),
    lod: $('perf-lod'),
    lodc: $('perf-lodc'),
    water: $('perf-water'),
    mem: $('perf-mem'),
    res: $('perf-res'),
    env: $('perf-env'),
  };
  private envWeather = $('env-weather');
  private envWeatherIcon = $('env-weather-icon');
  private envWind = $('env-wind');
  private envWindDot = $('env-wind-dot');
  private envLastKey = '';
  private perfVisible = false;
  private callbacks: HudCallbacks;
  private currentTime: TimeOfDay = 'dawn';
  private currentRegion: BiomeId | null = null;
  private toastTimer: number | null = null;
  private hudVisible = true;
  private pausedMode = false;

  constructor(callbacks: HudCallbacks) {
    this.callbacks = callbacks;
    this.bind();
    this.setTime('dawn');
    this.buildMinimapBase();
  }

  private bind() {
    document.querySelectorAll<HTMLButtonElement>('#start-time-picker .time-card').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.time as TimeOfDay;
        this.callbacks.onTime(id);
      });
    });
    document.querySelectorAll<HTMLButtonElement>('#hud-time-picker button').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const id = btn.dataset.time as TimeOfDay;
        this.callbacks.onTime(id);
      });
    });
    $('btn-enter').addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onEnter();
    });
    this.start.addEventListener('click', (e) => {
      const t = e.target as HTMLElement;
      if (t.closest('button')) return;
      this.callbacks.onEnter();
    });
    this.btnAudio.addEventListener('click', (e) => {
      e.stopPropagation();
      this.callbacks.onToggleMute();
    });
    $('btn-help').addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleHelp();
    });
    $('btn-help-close').addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeHelp();
    });
  }

  // ------------------------------------------------------------------
  // 加载与开始界面
  // ------------------------------------------------------------------
  setLoading(progress: number, label: string, tip?: string) {
    const p = Math.round(clamp(progress, 0, 1) * 100);
    this.loadProgress.style.width = `${p}%`;
    this.loadPercent.textContent = `${p}%`;
    this.loadStage.textContent = label;
    if (tip) this.loadTip.textContent = tip;
  }

  finishLoading() {
    this.loading.classList.add('hidden');
    window.setTimeout(() => {
      if (this.loading.parentElement) this.loading.style.display = 'none';
    }, 1100);
  }

  showStart(paused = false) {
    this.pausedMode = paused;
    this.start.classList.remove('hidden');
    this.start.classList.toggle('paused', paused);
    if (paused) {
      this.startEyebrow.textContent = 'PAUSED · TAKE A BREATH';
      this.startTitle.textContent = '林间小憩';
      this.startLead.textContent = '脚步暂歇，风仍在树梢穿行。点击下方按钮重新回到森林，或换一个光影时刻再出发。';
      this.btnEnterLabel.textContent = '继续探索';
      this.startNote.innerHTML = '点击后重新锁定鼠标 · 按 <kbd>ESC</kbd> 再次释放';
    } else {
      this.startEyebrow.textContent = 'IMMERSIVE PRIMAL FOREST · 3D ECOSYSTEM';
      this.startTitle.textContent = '幽林秘境';
      this.startLead.textContent =
        '晨雾从山谷升起，阳光穿过千年古树的枝桠，落在蜿蜒的溪水上。沿着河岸、密林与藤蔓深处走去，寻找瀑布、竹海与巨树下的幽深树洞。';
      this.btnEnterLabel.textContent = '进入森林';
      this.startNote.innerHTML = '点击后锁定鼠标 · 按 <kbd>ESC</kbd> 可随时释放并暂停';
    }
    const panel = this.start.querySelector('.start-panel') as HTMLElement | null;
    if (panel) {
      panel.style.animation = 'none';
      void panel.offsetHeight;
      panel.style.animation = '';
    }
  }

  hideStart() {
    this.start.classList.add('hidden');
    this.hud.classList.toggle('hidden', !this.hudVisible);
  }

  setPausedMode(paused: boolean) {
    this.pausedMode = paused;
  }

  isStartVisible(): boolean {
    return !this.start.classList.contains('hidden');
  }

  // ------------------------------------------------------------------
  // 时刻与音频
  // ------------------------------------------------------------------
  setTime(id: TimeOfDay) {
    this.currentTime = id;
    document.querySelectorAll<HTMLButtonElement>('.time-card, #hud-time-picker button').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.time === id);
      btn.setAttribute('aria-pressed', btn.dataset.time === id ? 'true' : 'false');
    });
    const info = TIME_PRESETS[id];
    if (this.loadStage) {
      // 仅更新加载界面未显示时的提示，避免覆盖加载文案
    }
    void info;
  }

  setAudioState(muted: boolean, started: boolean) {
    this.btnAudio.classList.toggle('muted', muted || !started);
    this.btnAudio.title = !started ? '环境音效（进入森林后开启）' : muted ? '取消静音 (M)' : '静音 (M)';
    this.btnAudio.setAttribute('aria-pressed', muted ? 'false' : 'true');
  }

  // ------------------------------------------------------------------
  // 区域与提示
  // ------------------------------------------------------------------
  setRegion(id: BiomeId, highlight = false) {
    if (id === this.currentRegion) return;
    this.currentRegion = id;
    const info = BIOME_INFO[id];
    this.regionName.textContent = info.name;
    this.regionEn.textContent = info.en;
    this.regionDesc.textContent = info.desc;
    if (highlight) {
      this.regionCard.classList.remove('flash');
      void this.regionCard.offsetWidth;
      this.regionCard.classList.add('flash');
    }
  }

  getRegion(): BiomeId | null {
    return this.currentRegion;
  }

  showToast(title: string, sub: string, duration = 3600) {
    this.toast.innerHTML = `<span class="toast-mark">✦</span><span class="toast-text"><span class="toast-title">${title}</span><span class="toast-sub">${sub}</span></span>`;
    this.toast.classList.add('show');
    if (this.toastTimer !== null) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.toast.classList.remove('show');
      this.toastTimer = null;
    }, duration);
  }

  // ------------------------------------------------------------------
  // 帮助 / HUD 显隐
  // ------------------------------------------------------------------
  toggleHelp(force?: boolean) {
    const show = force ?? this.helpPanel.classList.contains('hidden');
    this.helpPanel.classList.toggle('hidden', !show);
  }

  closeHelp() {
    this.helpPanel.classList.add('hidden');
  }

  isHelpVisible(): boolean {
    return !this.helpPanel.classList.contains('hidden');
  }

  toggleHud(force?: boolean): boolean {
    this.hudVisible = force ?? !this.hudVisible;
    if (!this.hudVisible) {
      this.hud.classList.add('hidden');
      this.closeHelp();
    } else if (!this.isStartVisible()) {
      this.hud.classList.remove('hidden');
    }
    return this.hudVisible;
  }

  isHudVisible(): boolean {
    return this.hudVisible;
  }

  setHudVisible(v: boolean) {
    this.hudVisible = v;
    if (!v) {
      this.hud.classList.add('hidden');
      this.closeHelp();
    } else if (!this.isStartVisible()) {
      this.hud.classList.remove('hidden');
    }
  }

  // ------------------------------------------------------------------
  // 每帧更新
  // ------------------------------------------------------------------
  setStats(fps: number, drawCalls: number, fov: number) {
    this.statFps.textContent = String(Math.round(fps));
    this.statDraw.textContent = String(drawCalls);
    this.statFov.textContent = `${Math.round(fov)}°`;
  }

  // ------------------------------------------------------------------
  // Performance HUD（F 键切换 / ?perf=1 默认开启）
  // ------------------------------------------------------------------
  setPerfVisible(v: boolean) {
    this.perfVisible = v;
    this.perfPanel.classList.toggle('hidden', !v);
  }

  isPerfVisible(): boolean {
    return this.perfVisible;
  }

  /** 更新顶部环境状态胶囊（天气 + 风力等级） */
  setEnv(weather: string, windName: string, windLevel: string) {
    const icons: Record<string, string> = { sunny: '☀', cloudy: '☁', fog: '≈', rain: '☂' };
    const names: Record<string, string> = { sunny: '晴朗', cloudy: '多云', fog: '轻雾', rain: '小雨' };
    const key = `${weather}|${windName}`;
    if (key === this.envLastKey) return;
    this.envLastKey = key;
    this.envWeatherIcon.textContent = icons[weather] ?? '☀';
    this.envWeather.textContent = names[weather] ?? weather;
    this.envWind.textContent = windName;
    this.envWindDot.className = `env-wind-dot ${windLevel}`;
  }

  updatePerf(p: PerfSnapshot) {
    const e = this.perfEls;
    e.fps.textContent = `${p.fps.toFixed(1)} FPS`;
    e.frame.textContent = `${p.frameMs.toFixed(2)} ms`;
    e.cpu.textContent = `${p.cpuUpdateMs.toFixed(2)} ms`;
    e.render.textContent = `${p.renderCpuMs.toFixed(2)} ms`;
    e.calls.textContent = String(p.calls);
    e.tris.textContent = p.triangles >= 1e6 ? `${(p.triangles / 1e6).toFixed(2)} M` : `${(p.triangles / 1e3).toFixed(0)} K`;
    if (!p.gpuSupported) {
      e.gpu.textContent = '设备不支持计时';
      e.passes.textContent = '–';
    } else if (!p.gpuEnabled) {
      e.gpu.textContent = '–（面板打开时采集）';
      e.passes.textContent = '–';
    } else {
      e.gpu.textContent = `${p.gpuTotalMs.toFixed(2)} ms`;
      const order = ['reflection', 'opaque', 'backdrop', 'effects', 'final'];
      e.passes.textContent = order
        .filter((k) => p.gpuPasses[k])
        .map((k) => `${k} ${p.gpuPasses[k].ema.toFixed(2)}ms`)
        .join(' · ');
    }
    e.chunks.textContent = `${p.chunksVisible} / ${p.chunksLoaded}（共 ${p.chunksTotal}，待构建 ${p.pendingBuilds}）`;
    e.lod.textContent = `${p.lod0} / ${p.lod1} / ${p.lod2}`;
    e.lodc.textContent = `${p.lodChunks0} / ${p.lodChunks1} / ${p.lodChunks2}`;
    e.water.textContent = `${p.waterBodies} 水体 · ${p.waterMeshes} 网格 · ${p.waterfallParts} 瀑布件 · ${p.particles} 粒子`;
    e.mem.textContent = `${p.memMB.toFixed(1)} MB（纹理 ${p.textures} / 几何 ${p.geometries} / 堆 ${p.jsHeapMB.toFixed(0)}）`;
    const wIcon: Record<string, string> = { sunny: '☀', cloudy: '☁', fog: '≈', rain: '☂' };
    e.env.textContent = `${wIcon[p.weatherKind] ?? ''} ${p.weatherKind} · ${p.windLevel} ${p.windStrength.toFixed(2)} · 阵风 ${p.windGust.toFixed(2)} · 雨 ${p.rain.toFixed(2)}`;
    e.res.textContent = `${p.width}×${p.height} @ ${p.pixelRatio.toFixed(2)}×`;
  }

  updateMinimap(x: number, z: number, yaw: number) {
    const ctx = this.minimapCanvas.getContext('2d');
    if (!ctx) return;
    const S = MAP_SIZE;
    if (this.minimapBase) {
      ctx.clearRect(0, 0, S, S);
      ctx.drawImage(this.minimapBase, 0, 0, S, S);
    }
    const toMap = (wx: number, wz: number): [number, number] => [((wx + MAP_RANGE) / (MAP_RANGE * 2)) * S, ((wz + MAP_RANGE) / (MAP_RANGE * 2)) * S];
    const [mx, my] = toMap(x, z);
    // 视野扇形：世界前方 = (-sin yaw, -cos yaw) → 地图坐标 (dx, dz)
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const heading = Math.atan2(fwdX, -fwdZ); // 0 = 北(-z)，顺时针为正
    ctx.save();
    ctx.translate(mx, my);
    const coneR = 34;
    const half = 0.58;
    const grad = ctx.createRadialGradient(0, 0, 2, 0, 0, coneR);
    grad.addColorStop(0, 'rgba(243, 220, 159, 0.42)');
    grad.addColorStop(1, 'rgba(243, 220, 159, 0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.arc(0, 0, coneR, heading - Math.PI / 2 - half, heading - Math.PI / 2 + half);
    ctx.closePath();
    ctx.fill();
    // 玩家箭头
    ctx.rotate(heading);
    ctx.fillStyle = '#fff7df';
    ctx.strokeStyle = 'rgba(10, 24, 17, 0.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(0, -7.5);
    ctx.lineTo(5, 5.4);
    ctx.lineTo(0, 2.6);
    ctx.lineTo(-5, 5.4);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    // 罗盘文字
    const deg = ((heading * 180) / Math.PI + 360) % 360;
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const dir = dirs[Math.round(deg / 45) % 8];
    this.compassDir.textContent = dir;
    this.compassDeg.textContent = `${String(Math.round(deg) % 360).padStart(3, '0')}°`;
    this.coords.textContent = `${Math.round(x)} · ${Math.round(z)}`;
    void fwdZ;
  }

  // ------------------------------------------------------------------
  // 小地图底图（一次性绘制）
  // ------------------------------------------------------------------
  private buildMinimapBase() {
    const N = 96;
    const temp = document.createElement('canvas');
    temp.width = N;
    temp.height = N;
    const tctx = temp.getContext('2d')!;
    const img = tctx.createImageData(N, N);
    const grassTints: Record<string, [number, number, number]> = {
      meadow: [132, 150, 76],
      deep: [58, 94, 66],
      jungle: [38, 104, 62],
      ancient: [118, 118, 66],
      valley: [128, 120, 92],
      falls: [82, 118, 100],
    };
    for (let py = 0; py < N; py++) {
      const z = -MAP_RANGE + ((py + 0.5) / N) * MAP_RANGE * 2;
      for (let px = 0; px < N; px++) {
        const x = -MAP_RANGE + ((px + 0.5) / N) * MAP_RANGE * 2;
        const s = terrainSurfaceAt(x, z);
        const w = biomeWeights(x, z);
        const sumW = w.meadow + w.deep + w.jungle + w.ancient + w.valley + w.falls + 1e-4;
        let gr = 0;
        let gg = 0;
        let gb = 0;
        (Object.keys(grassTints) as (keyof typeof grassTints)[]).forEach((k) => {
          const t = grassTints[k];
          const wk = w[k as keyof typeof w] / sumW;
          gr += t[0] * wk;
          gg += t[1] * wk;
          gb += t[2] * wk;
        });
        let r = gr * s.grass + 96 * s.dirt + 128 * s.rock + 178 * s.sand;
        let g = gg * s.grass + 76 * s.dirt + 122 * s.rock + 162 * s.sand;
        let b = gb * s.grass + 50 * s.dirt + 106 * s.rock + 118 * s.sand;
        // 高度明暗
        const shade = 0.82 + clamp((s.h - 2) * 0.014, -0.14, 0.28) + (fbm(x * 0.05, z * 0.05, 2, 5) - 0.5) * 0.18;
        r *= shade;
        g *= shade;
        b *= shade;
        // 高原 / 崖顶
        const pf = 1 - smoothstep(cliffLineZ(x) + 1, cliffLineZ(x) + 11, z);
        if (pf > 0) {
          const hi = clamp((s.h - 18) / 26, 0, 1);
          const mr = 92 + hi * 36;
          const mg = 108 + hi * 34;
          const mb = 104 + hi * 30;
          r = r * (1 - pf) + mr * pf;
          g = g * (1 - pf) + mg * pf;
          b = b * (1 - pf) + mb * pf;
        }
        // 外围山体
        const rr = Math.hypot(x, z);
        if (rr > 200) {
          const k = smoothstep(200, 240, rr) * 0.55;
          const mr = 86 + clamp((s.h - 20) * 0.9, 0, 40);
          r = r * (1 - k) + mr * k;
          g = g * (1 - k) + (mr + 8) * k;
          b = b * (1 - k) + (mr + 6) * k;
        }
        // 河流与水潭
        const info = river.query(x, z);
        const pm = poolMetric(x, z);
        if (info.dist < info.halfWidth * 1.1 + 0.6) {
          const k = 0.85;
          r = r * (1 - k) + 74 * k;
          g = g * (1 - k) + 148 * k;
          b = b * (1 - k) + 172 * k;
        }
        if (pm.r < pm.edge + 2.4) {
          const k = 0.9;
          r = r * (1 - k) + 64 * k;
          g = g * (1 - k) + 140 * k;
          b = b * (1 - k) + 170 * k;
        }
        const i = (py * N + px) * 4;
        img.data[i] = clamp(r, 0, 255);
        img.data[i + 1] = clamp(g, 0, 255);
        img.data[i + 2] = clamp(b, 0, 255);
        img.data[i + 3] = 255;
      }
    }
    tctx.putImageData(img, 0, 0);
    const base = document.createElement('canvas');
    base.width = MAP_SIZE;
    base.height = MAP_SIZE;
    const ctx = base.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(temp, 0, 0, MAP_SIZE, MAP_SIZE);
    const S = MAP_SIZE;
    const toMap = (wx: number, wz: number): [number, number] => [((wx + MAP_RANGE) / (MAP_RANGE * 2)) * S, ((wz + MAP_RANGE) / (MAP_RANGE * 2)) * S];

    // 等高线装饰
    ctx.save();
    ctx.globalAlpha = 0.12;
    ctx.strokeStyle = '#fff3d0';
    ctx.lineWidth = 0.8;
    for (let k = 0; k < 32; k++) {
      const x = -MAP_RANGE + (k / 16) * MAP_RANGE * 2;
      const [mx] = toMap(x, 0);
      ctx.beginPath();
      ctx.moveTo(mx, 0);
      ctx.lineTo(mx, S);
      ctx.stroke();
    }
    for (let k = 0; k < 32; k++) {
      const z = -MAP_RANGE + (k / 16) * MAP_RANGE * 2;
      const [, my] = toMap(0, z);
      ctx.beginPath();
      ctx.moveTo(0, my);
      ctx.lineTo(S, my);
      ctx.stroke();
    }
    ctx.restore();

    // 水流转折高光
    ctx.save();
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(190, 236, 248, 0.45)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    for (let k = 0; k <= 120; k++) {
      const s = river.sample(k / 120);
      const [mx, my] = toMap(s.x, s.z);
      if (k === 0) ctx.moveTo(mx, my);
      else ctx.lineTo(mx, my);
    }
    ctx.stroke();
    ctx.restore();

    // 瀑布标记
    {
      const [mx, my] = toMap(WATERFALL.x, WATERFALL.baseZ + 3);
      ctx.save();
      ctx.translate(mx, my);
      ctx.fillStyle = 'rgba(6, 18, 14, 0.72)';
      ctx.beginPath();
      ctx.arc(0, 0, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(143, 215, 236, 0.9)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.strokeStyle = '#b9ecfa';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(-2.6, -3.6);
      ctx.lineTo(-2.6, 2.4);
      ctx.moveTo(0, -4.2);
      ctx.lineTo(0, 3.4);
      ctx.moveTo(2.6, -3.6);
      ctx.lineTo(2.6, 2.4);
      ctx.stroke();
      ctx.restore();
    }
    // 古树标记
    {
      const [mx, my] = toMap(ANCIENT_TREE_POS.x, ANCIENT_TREE_POS.z);
      ctx.save();
      ctx.translate(mx, my);
      ctx.fillStyle = 'rgba(6, 18, 14, 0.72)';
      ctx.beginPath();
      ctx.arc(0, 0, 9.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(240, 197, 107, 0.95)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // 小树符号
      ctx.fillStyle = '#f0c56b';
      ctx.beginPath();
      ctx.arc(0, -1.2, 4.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillRect(-1.1, 1.2, 2.2, 4.6);
      ctx.restore();
    }
    // 洞穴标记
    {
      const [mx, my] = toMap(-129 + 0.5, -43);
      ctx.save();
      ctx.translate(mx, my);
      ctx.fillStyle = 'rgba(6, 18, 14, 0.72)';
      ctx.beginPath();
      ctx.arc(0, 0, 8.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(204, 194, 172, 0.9)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
      ctx.fillStyle = '#d8cdb6';
      ctx.beginPath();
      ctx.moveTo(-4, 3.4);
      ctx.lineTo(-4, 0);
      ctx.arc(0, 0, 4, Math.PI, 0);
      ctx.lineTo(4, 3.4);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#0b1a14';
      ctx.beginPath();
      ctx.moveTo(-1.6, 3.2);
      ctx.lineTo(-1.6, 0.4);
      ctx.arc(0, 0.4, 1.6, Math.PI, 0);
      ctx.lineTo(1.6, 3.2);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    // 出生点标记
    {
      const [mx, my] = toMap(WORLD.spawn.x, WORLD.spawn.z);
      ctx.save();
      ctx.translate(mx, my);
      ctx.strokeStyle = 'rgba(255, 245, 220, 0.8)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.arc(0, 0, 3.4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 245, 220, 0.9)';
      ctx.beginPath();
      ctx.arc(0, 0, 1.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 内阴影与暗角
    const vg = ctx.createRadialGradient(S / 2, S / 2, S * 0.32, S / 2, S / 2, S * 0.72);
    vg.addColorStop(0, 'rgba(4, 12, 9, 0)');
    vg.addColorStop(1, 'rgba(4, 12, 9, 0.55)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, S, S);

    this.minimapBase = base;
  }
}

export { TIME_PRESETS, TIME_ORDER };
