import './style.css';
import * as THREE from 'three';
import { clamp, fbm, lerp, RNG, smoothstep } from './core/noise';
import { RenderPipeline } from './core/pipeline';
import {
  ANCIENT_TREE_POS,
  BIOME_INFO,
  POOL,
  WATERFALL,
  WORLD,
  biomeWeights,
  cliffLineZ,
  poolMetric,
  regionAt,
  river,
  type BiomeId,
} from './world/config';
import { heightAt, streamCenterX } from './world/heightfield';
import { createTerrain } from './world/terrain';
import { TIME_PRESETS, createSky, type SkyState, type TimeOfDay } from './world/sky';
import { createWater, WATER_DEBUG_LAYER } from './world/water';
import { createWaterfall } from './world/waterfall';
import { createRocks } from './world/rocks';
import { createTextures } from './vegetation/textures';
import { coniferLightUniforms, createPlantMaterials, windUniforms } from './vegetation/materials';
import { createForest } from './vegetation/forest';
import { createUndergrowth } from './vegetation/undergrowth';
import { createVines } from './vegetation/vines';
import { createAtmosphere } from './effects/atmosphere';
import { createWeatherFx } from './effects/weatherFx';
import { StreamingSystem } from './world/streaming';
import { setStreamingSystem } from './vegetation/instancer';
import { ColliderGrid } from './player/colliders';
import { FirstPersonController, type PlayerState } from './player/player';
import { AudioEngine } from './audio/audio';
import { Hud, type PerfSnapshot } from './ui/hud';
import { EnvironmentController } from './world/environment';
import { WEATHER_INFO, type WeatherKind } from './world/envUniforms';

const tick = () =>
  new Promise<void>((resolve) => {
    let done = false;
    const fin = () => {
      if (!done) {
        done = true;
        resolve();
      }
    };
    requestAnimationFrame(fin);
    window.setTimeout(fin, 50);
  });

/** 生成体积光柱的目标点：它们会随太阳方向实时改变朝向 */
function createShaftTargets(): { x: number; y: number; z: number; h: number; w: number; a: number }[] {
  const rng = new RNG(515151);
  const out: { x: number; y: number; z: number; h: number; w: number; a: number }[] = [];
  const sampleRegion = (
    cx: number,
    cz: number,
    radius: number,
    count: number,
    opts: { alpha: [number, number]; height: [number, number]; width: [number, number]; waterSkim?: boolean; minDist?: number },
  ) => {
    let placed = 0;
    let tries = 0;
    while (placed < count && tries < count * 30) {
      tries++;
      const a = rng.float(0, Math.PI * 2);
      const rr = Math.sqrt(rng.float(0, 1)) * radius;
      const x = cx + Math.cos(a) * rr;
      const z = cz + Math.sin(a) * rr;
      if (Math.hypot(x, z) > 226) continue;
      if (opts.minDist && Math.hypot(x - cx, z - cz) < opts.minDist) continue;
      const info = river.query(x, z);
      if (!opts.waterSkim && info.dist < info.halfWidth * 1.05 + 1.2) continue;
      const pm = poolMetric(x, z);
      if (!opts.waterSkim && pm.r < pm.edge + 2.6) continue;
      if (z < -146 && Math.abs(x - streamCenterX(z)) < 6.5) continue;
      const czLine = cliffLineZ(x);
      if (z > czLine - 1 && z < czLine + 11) continue;
      if (Math.hypot(x - ANCIENT_TREE_POS.x, z - ANCIENT_TREE_POS.z) < 10) continue;
      let y = heightAt(x, z);
      if (opts.waterSkim) {
        if (pm.r < pm.edge + 2.4) y = Math.max(y, POOL.waterY + 0.15);
        else if (info.dist < info.halfWidth * 1.08) y = Math.max(y, info.surfaceY + 0.15);
      }
      out.push({
        x,
        y: y + 0.25,
        z,
        h: rng.float(opts.height[0], opts.height[1]),
        w: rng.float(opts.width[0], opts.width[1]),
        a: rng.float(opts.alpha[0], opts.alpha[1]),
      });
      placed++;
    }
  };
  // 瀑布水雾区：强烈而柔和的光束
  sampleRegion(WATERFALL.x + 0.5, WATERFALL.baseZ + 13, 17, 12, { alpha: [0.12, 0.22], height: [18, 26], width: [2.6, 4.8], waterSkim: true });
  // 深林
  sampleRegion(66, -62, 78, 18, { alpha: [0.055, 0.125], height: [15, 24], width: [1.6, 3.6], minDist: 8 });
  // 丛林
  sampleRegion(112, 34, 58, 12, { alpha: [0.06, 0.13], height: [16, 23], width: [1.8, 3.8], minDist: 6 });
  // 古树周围
  sampleRegion(ANCIENT_TREE_POS.x, ANCIENT_TREE_POS.z, 40, 10, { alpha: [0.075, 0.15], height: [20, 30], width: [2.2, 4.6], minDist: 12 });
  // 草甸与河谷
  sampleRegion(32, 148, 70, 7, { alpha: [0.04, 0.085], height: [12, 20], width: [1.8, 3.2], minDist: 4 });
  sampleRegion(0, 60, 60, 6, { alpha: [0.04, 0.09], height: [13, 21], width: [1.8, 3.4], waterSkim: true });
  // 山谷
  sampleRegion(-118, -45, 68, 9, { alpha: [0.05, 0.11], height: [15, 24], width: [1.8, 3.8], minDist: 6 });
  return out;
}

const fogGreyTmp = new THREE.Color();
/** 若 sky 模块尚未提供 setWeather，则在主循环里做等价的天气修正（避免依赖缺失） */
function applyWeatherFallback(ss: SkyState, w: { cloudCover: number; rain: number; fog: number; dim: number }) {
  const dim = w.dim;
  ss.sunIntensity *= 1 - dim * 0.62;
  ss.hemiIntensity *= 1 - dim * 0.18;
  ss.fogDensity *= 1 + w.fog * 1.5 + w.rain * 0.45 + w.cloudCover * 0.12;
  fogGreyTmp.copy(ss.fogColor);
  const g = (fogGreyTmp.r + fogGreyTmp.g + fogGreyTmp.b) / 3;
  fogGreyTmp.setRGB(g * 0.9 + 0.08, g * 0.92 + 0.085, g * 0.95 + 0.09);
  ss.fogColor.lerp(fogGreyTmp, clamp(w.fog * 0.4 + w.rain * 0.3 + w.cloudCover * 0.08, 0, 0.6));
}

async function boot() {
  const canvas = document.getElementById('scene') as HTMLCanvasElement;
  const params = new URLSearchParams(window.location.search);
  const lowQualityParam = params.get('quality') === 'low' || params.get('low') === '1';
  const forcedDpr = params.has('dpr') ? Number(params.get('dpr')) : NaN;

  // --- HUD 先建立，让加载界面立即可见 ---
  let enterForest: () => void = () => undefined;
  let handleTime: (id: TimeOfDay, fromUser?: boolean) => void = () => undefined;
  let toggleMute: () => void = () => undefined;
  const hud = new Hud({
    onEnter: () => enterForest(),
    onTime: (id) => handleTime(id, true),
    onToggleMute: () => toggleMute(),
  });
  hud.setLoading(0.02, '正在唤醒森林…', '清晨的薄雾正沿着河谷漫上来。');

  // --- 渲染器 ---
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
      stencil: false,
    });
  } catch (err) {
    showFatal('无法初始化 WebGL2 渲染器', err);
    return;
  }
  if (!renderer.capabilities.isWebGL2) {
    showFatal('当前浏览器不支持 WebGL2', '请使用最新版 Chrome / Edge / Firefox / Safari，并开启硬件加速。');
    return;
  }
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.setClearColor(0x000000, 1);

  let pixelRatio = Number.isFinite(forcedDpr) ? clamp(forcedDpr, 0.5, 2) : Math.min(window.devicePixelRatio || 1, lowQualityParam ? 0.85 : 1.35);
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(67, window.innerWidth / window.innerHeight, 0.12, 900);
  camera.rotation.order = 'YXZ';

  const applySize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(w, h, false);
    camera.aspect = w / Math.max(1, h);
    camera.updateProjectionMatrix();
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    pipeline?.setSize(size.x, size.y);
  };

  // ---------------------------------------------------------------------
  // 分阶段构建世界
  // ---------------------------------------------------------------------
  hud.setLoading(0.07, '正在调配森林的色彩与纹理…');
  await tick();
  const tex = createTextures(maxAniso);

  hud.setLoading(0.16, '正在点亮天空，烘焙 HDR 环境光…');
  await tick();
  const sky = createSky(renderer, scene);

  let pipeline: RenderPipeline | null = null;
  pipeline = new RenderPipeline(renderer, scene, camera, { lowQuality: lowQualityParam });
  applySize();
  window.addEventListener('resize', applySize);

  hud.setLoading(0.26, '正在隆起山丘、河谷与崖壁…');
  await tick();
  const terrain = createTerrain(tex);
  scene.add(terrain.mesh);

  hud.setLoading(0.36, '正在规划森林分区、流式加载系统与岩石…');
  await tick();
  const colliders = new ColliderGrid();
  const streaming = new StreamingSystem(scene);
  setStreamingSystem(streaming);
  const rocks = createRocks(scene, tex, colliders, streaming);

  hud.setLoading(0.44, '正在引来溪流与深潭…');
  await tick();
  // 水体在岩石之后创建：河流 / 水潭中的岩石位置可用于水面绕流与湿润效果
  const water = createWater(scene);
  const waterfall = createWaterfall(scene, tex, water.noiseTex);
  const setWaterDebug = (on: boolean) => {
    water.setDebug(on);
    pipeline!.debugLayer = on ? WATER_DEBUG_LAYER : 0;
    hud.showToast(on ? 'Water Debug Mode 已开启' : 'Water Debug Mode 已关闭', on ? '黄=网格 青=边界 绿=法线 蓝=地形探针 品红=瀑布流向 红=交叉/悬空 · 按 G 切换' : '调试叠加层已隐藏', 2600);
  };

  hud.setLoading(0.52, '正在种下千年古树与整片森林…');
  await tick();
  const mats = createPlantMaterials(tex);
  const forest = createForest(scene, renderer, mats, tex, colliders, streaming);

  hud.setLoading(0.68, '正在铺开草地、野花、蕨类与竹林…');
  await tick();
  const undergrowth = createUndergrowth(scene, tex, mats, colliders);
  setStreamingSystem(null);
  streaming.setLod2Material(mats.lod2);
  streaming.finalize();

  hud.setLoading(0.80, '正在编织丛林深处的藤蔓…');
  await tick();
  const vines = createVines(scene, mats, forest.ancient, forest.anchors);

  hud.setLoading(0.87, '正在放飞蝴蝶、鸟群，并撒下晨光…');
  await tick();
  const atmosphere = createAtmosphere(scene, tex, forest.ancient, createShaftTargets());
  const weatherFx = createWeatherFx(scene);

  // ---------------------------------------------------------------------
  // 控制器、音频与状态
  // ---------------------------------------------------------------------
  let started = false;
  let paused = false;
  let lockAcquiredOnce = false;
  let currentTime: TimeOfDay = 'dawn';
  let currentRegion: BiomeId | null = null;
  const visited = new Set<BiomeId>();
  let dragFallback = false;
  let lastDragX = 0;
  let lastDragY = 0;

  const controller = new FirstPersonController(camera, colliders, canvas, {
    onLockChange: (locked) => {
      document.body.classList.toggle('is-locked', locked);
      if (locked) {
        lockAcquiredOnce = true;
        controller.freeMove = false;
        controller.enabled = true;
        paused = false;
        hud.setPausedMode(false);
        hud.hideStart();
        audioEngine.updateProximity(0.1, 0.05, elapsed);
      } else if (started && lockAcquiredOnce && !paused) {
        paused = true;
        controller.freeMove = false;
        controller.enabled = false;
        hud.showStart(true);
      }
    },
  });
  controller.targetFov = 67;

  const audioEngine = new AudioEngine();
  hud.setAudioState(false, false);

  // 统一环境控制器（风 / 天气 / 玩家交互）与音频帧信息（复用对象，零每帧分配）
  const env = new EnvironmentController();
  const envPlayer = { x: WORLD.spawn.x, y: 0, z: WORLD.spawn.z, vx: 0, vz: 0, speed: 0, inWater: false, waterDepth: 0 };
  const audioInfo = {
    env: env.envSnap,
    listenerX: 0, listenerY: 0, listenerZ: 0,
    forwardX: 0, forwardY: 0, forwardZ: -1,
    upX: 0, upY: 1, upZ: 0,
    playerX: WORLD.spawn.x, playerY: 0, playerZ: WORLD.spawn.z,
    playerVx: 0, playerVz: 0, speed: 0,
    inWater: false, waterDepth: 0,
    region: 'meadow' as BiomeId,
  };
  const WEATHER_HINTS: Record<WeatherKind, string> = {
    sunny: '云开雾散，阳光重新洒进林间',
    cloudy: '云层漫过树冠，光线变得柔和',
    fog: '薄雾从河谷升起，远景渐渐朦胧',
    rain: '细雨落下，草叶与水面泛起涟漪',
  };
  let lastWeatherTarget: WeatherKind = 'sunny';
  let envSnap = env.envSnap;
  const cycleWeather = () => {
    const kind = env.cycleWeather();
    if (started && !paused && !hud.isStartVisible()) {
      const info = WEATHER_INFO[kind];
      hud.showToast(`天气变化 · ${info.name}`, `${info.en} — ${WEATHER_HINTS[kind]}`, 3200);
    }
    return kind;
  };

  function setTime(id: TimeOfDay, fromUser = false) {
    const animate = started && !paused && !hud.isStartVisible();
    if (fromUser) {
      sky.setPreset(id, !animate);
      // preview 环境下（尚未开始 / 暂停中）立即生效
      if (!animate) {
        // sky.setPreset(id, true) 已完成
      }
    } else {
      sky.setPreset(id, !animate);
    }
    currentTime = id;
    hud.setTime(id);
    audioEngine.setTimeOfDay(id);
    if (animate && fromUser) {
      const info = TIME_PRESETS[id];
      hud.showToast(`${info.name} · ${info.en}`, info.hint, 3000);
    }
  }

  function cycleTime() {
    const order: TimeOfDay[] = ['dawn', 'noon', 'dusk'];
    const next = order[(order.indexOf(currentTime) + 1) % order.length];
    setTime(next, true);
  }

  function resetToSpawn() {
    controller.teleport(WORLD.spawn.x, WORLD.spawn.z, WORLD.spawn.yaw, WORLD.spawn.pitch);
    hud.showToast('回到初始草甸', '沿着河岸向西北出发，去寻访飞瀑与古树', 3200);
  }

  async function toggleAudio() {
    if (!audioEngine.ready) {
      const ok = await audioEngine.start();
      audioEngine.setTimeOfDay(currentTime);
      if (ok) {
        audioEngine.setMuted(false);
        hud.setAudioState(false, true);
        hud.showToast('环境音效已开启', '风、溪流、瀑布与林间鸟鸣', 2400);
      } else {
        hud.showToast('无法启用音频', '当前浏览器限制了 WebAudio', 2800);
      }
      return;
    }
    const muted = audioEngine.toggleMute();
    hud.setAudioState(muted, true);
    hud.showToast(muted ? '环境音效已静音' : '环境音效已开启', muted ? '按 M 取消静音' : '风、溪流、瀑布与林间鸟鸣', 2000);
  }
  toggleMute = () => {
    void toggleAudio();
  };

  enterForest = () => {
    if (!started) {
      started = true;
      paused = false;
      hud.hideStart();
      controller.enabled = true;
      controller.freeMove = true;
      controller.requestLock();
      // 音频必须由用户手势启动
      void audioEngine.start().then((ok) => {
        audioEngine.setTimeOfDay(currentTime);
        hud.setAudioState(audioEngine.isMuted, ok);
      });
      hud.showToast('旅程开始 · 外围草甸', '沿着河流向西北走，去寻访飞瀑与千年古树', 4600);
    } else if (paused) {
      paused = false;
      hud.setPausedMode(false);
      hud.hideStart();
      controller.enabled = true;
      controller.freeMove = true;
      controller.requestLock();
    }
  };

  handleTime = (id, fromUser = true) => {
    if (started && !paused && !hud.isStartVisible()) {
      setTime(id, fromUser);
    } else {
      // 预览状态立即切换
      sky.setPreset(id, true);
      currentTime = id;
      hud.setTime(id);
      audioEngine.setTimeOfDay(id);
    }
  };

  // 键盘快捷键
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (e.code === 'Digit1') handleTime('dawn');
    else if (e.code === 'Digit2') handleTime('noon');
    else if (e.code === 'Digit3') handleTime('dusk');
    else if (e.code === 'KeyT') cycleTime();
    else if (e.code === 'KeyM') void toggleAudio();
    else if (e.code === 'KeyH' && started) {
      hud.toggleHud();
    } else if (e.code === 'KeyG') {
      setWaterDebug(!water.debugEnabled());
    } else if (e.code === 'KeyF') {
      setPerfPanel(!perfPanelOn);
    } else if (e.code === 'KeyB') {
      cycleWeather();
    } else if (e.code === 'KeyV') {
      env.forceGust(0.82);
    } else if (e.code === 'KeyR' && started) {
      resetToSpawn();
    } else if (e.code === 'Escape') {
      if (hud.isHelpVisible()) hud.closeHelp();
    } else if ((e.code === 'KeyP' || e.code === 'Slash') && started) {
      hud.toggleHelp();
    }
  });

  // 指针锁定不可用时的拖拽视角兜底
  canvas.addEventListener('mousedown', (e) => {
    if (!started || paused || controller.locked) return;
    dragFallback = true;
    lastDragX = e.clientX;
    lastDragY = e.clientY;
    if (!lockAcquiredOnce) controller.requestLock();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragFallback || controller.locked) return;
    const dx = e.clientX - lastDragX;
    const dy = e.clientY - lastDragY;
    lastDragX = e.clientX;
    lastDragY = e.clientY;
    controller.yaw -= dx * 0.0032;
    controller.pitch = clamp(controller.pitch - dy * 0.0032, -1.42, 1.42);
  });
  window.addEventListener('mouseup', () => {
    dragFallback = false;
  });
  // 点击画布请求重新锁定
  canvas.addEventListener('click', () => {
    if (started && !paused && !controller.locked && hud.isStartVisible() === false) {
      controller.requestLock();
    }
  });

  // ---------------------------------------------------------------------
  // 主循环
  // ---------------------------------------------------------------------
  hud.setLoading(0.94, '正在做最后的调试与着色器编译…');
  await tick();

  // 预热一帧，编译着色器
  controller.update(0.016);
  controller.teleport(WORLD.spawn.x, WORLD.spawn.z, WORLD.spawn.yaw, WORLD.spawn.pitch);
  camera.updateMatrixWorld(true);
  camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
  hud.setLoading(0.95, '正在加载并烘焙出生点周边的森林区块…');
  await tick();
  streaming.warmupSync(camera);
  hud.setLoading(0.98, '正在编译着色器与光照…');
  await tick();
  const focusTmp = new THREE.Vector3();
  const fwdTmp = new THREE.Vector3();
  const lastState: PlayerState = {
    x: WORLD.spawn.x,
    y: heightAt(WORLD.spawn.x, WORLD.spawn.z),
    z: WORLD.spawn.z,
    speed: 0,
    inWater: false,
    waterDepth: 0,
    region: 'meadow',
    distanceToWater: 10,
  };

  const warm = () => {
    camera.updateMatrixWorld(true);
    fwdTmp.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const fx = camera.position.x + fwdTmp.x * 20;
    const fz = camera.position.z + fwdTmp.z * 20;
    focusTmp.set(fx, heightAt(fx, fz) + 1, fz);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();
    sky.update(0.016, camera, focusTmp, 0);
    water.update(sky.current, pipeline!, camera, 0);
    waterfall.update(sky.current, pipeline!, camera, 0);
    streaming.update(camera, 0);
    pipeline!.render(0, sky.current, false, true);
  };
  warm();
  warm();

  let lastNow = performance.now();
  let elapsed = 0;
  let fpsSmooth = 60;
  let statTimer = 0;
  let regionTimer = 0;
  let degraded = false;
  let frameCount = 0;
  let perfTimer = 0;
  let debugFreeze = false;
  let reflectPlaneY = POOL.waterY;
  let poolPlanarValid = true;
  let poolGapNow = 0;
  let riverGapNow = 0;
  let riverAheadDot = 0;
  let wadeAccum = 0;
  let wasInWater = false;
  let envUiTimer = 0;
  let envLastLevel = '';
  let lastShadowX = 1e9;
  let lastShadowZ = 1e9;
  let lastShadowTime = -10;
  let lastShadowKey = '';
  let shadowForceCounter = 0;
  const riverInfoTmp = { x: 0, z: 0 };
  const camFwdTmp = new THREE.Vector3();

  // --- 性能监控状态（Performance HUD / getPerfStats）---
  let cpuUpdateEma = 0;
  let renderCpuEma = 0;
  let frameMsEma = 16.7;
  let perfUiTimer = 0;
  let minimapTimer = 0;
  let perfPanelOn = false;
  const perfMem = (performance as unknown as { memory?: { usedJSHeapSize?: number } }).memory;

  const gatherPerf = (): PerfSnapshot => {
    const g = pipeline!.gpuProfiler.getStats();
    const gpuPasses: Record<string, { ms: number; ema: number }> = {};
    for (const k in g.passes) gpuPasses[k] = g.passes[k];
    const st = streaming.stats;
    const info = renderer.info;
    const jsHeapMB = perfMem && perfMem.usedJSHeapSize ? perfMem.usedJSHeapSize / 1048576 : 0;
    // GPU 资源估算：纹理按张均 0.35MB、几何按个均 0.06MB、流式 Chunk 顶点按 44B/顶点（pos/nor/uv/col/wind + index）
    const memMB = jsHeapMB + info.memory.textures * 0.35 + info.memory.geometries * 0.06 + (st.verticesLoaded * 48) / 1048576;
    return {
      fps: fpsSmooth,
      frameMs: frameMsEma,
      cpuUpdateMs: cpuUpdateEma,
      renderCpuMs: renderCpuEma,
      calls: info.render.calls,
      triangles: info.render.triangles,
      gpuSupported: g.supported,
      gpuEnabled: g.enabled,
      gpuTotalMs: g.totalMs,
      gpuPasses,
      chunksVisible: st.chunksVisible,
      chunksLoaded: st.chunksLoaded,
      chunksTotal: st.chunksTotal,
      pendingBuilds: st.pendingBuilds,
      lod0: st.lod.lod0,
      lod1: st.lod.lod1,
      lod2: st.lod.lod2,
      lodChunks0: st.lodChunks.lod0,
      lodChunks1: st.lodChunks.lod1,
      lodChunks2: st.lodChunks.lod2,
      waterBodies: 3,
      waterMeshes: 3,
      waterfallParts: waterfall.parts,
      particles: waterfall.particleCount + atmosphere.particles + (envSnap.weather.rain > 0.02 ? weatherFx.particleCount : 0),
      geometries: info.memory.geometries,
      textures: info.memory.textures,
      programs: info.programs ? info.programs.length : 0,
      jsHeapMB,
      memMB,
      width: pipeline!.width,
      height: pipeline!.height,
      pixelRatio,
      weatherKind: envSnap.weather.target,
      windLevel: envSnap.wind.level,
      windStrength: envSnap.wind.strength,
      windDir: envSnap.wind.angle,
      windGust: envSnap.wind.gust,
      rain: envSnap.weather.rain,
      wetness: envSnap.weather.wetness,
      fallsProximity: envSnap.fallsProximity,
    };
  };

  const setPerfPanel = (on: boolean) => {
    perfPanelOn = on;
    hud.setPerfVisible(on);
    pipeline!.gpuProfiler.setEnabled(on);
    perfUiTimer = 0;
  };

  const frame = (now: number) => {
    requestAnimationFrame(frame);
    if (debugFreeze) {
      lastNow = now;
      return;
    }
    const rawDt = (now - lastNow) / 1000;
    lastNow = now;
    const dt = clamp(rawDt, 0.0005, 0.08);
    const frameT0 = performance.now();
    elapsed += dt;
    frameCount++;
    fpsSmooth = lerp(fpsSmooth, 1 / Math.max(rawDt, 0.001), 0.055);
    frameMsEma = lerp(frameMsEma, rawDt * 1000, 0.07);
    renderer.info.reset();

    // --- 玩家 / 待机镜头 ---
    if (started) {
      if (!paused) {
        const st = controller.update(dt);
        Object.assign(lastState, st);
      }
    } else {
      // 开始界面背后的实时“呼吸镜头”
      const gy = heightAt(WORLD.spawn.x, WORLD.spawn.z);
      camera.position.set(WORLD.spawn.x, gy + 1.72 + Math.sin(elapsed * 0.4) * 0.025, WORLD.spawn.z);
      camera.rotation.set(WORLD.spawn.pitch + Math.sin(elapsed * 0.23) * 0.012, WORLD.spawn.yaw + Math.sin(elapsed * 0.17) * 0.04, 0);
    }
    camera.updateMatrixWorld(true);
    camera.matrixWorldInverse.copy(camera.matrixWorld).invert();

    // --- 光照焦点 ---
    camera.getWorldDirection(fwdTmp);
    const fx = camera.position.x + fwdTmp.x * 20;
    const fz = camera.position.z + fwdTmp.z * 20;
    focusTmp.set(fx, heightAt(fx, fz) + 1.0, fz);

    // --- 统一环境状态（风 / 天气 / 玩家交互）---
    if (started && !paused) {
      envPlayer.x = controller.position.x;
      envPlayer.y = controller.position.y;
      envPlayer.z = controller.position.z;
      envPlayer.vx = controller.velocity.x;
      envPlayer.vz = controller.velocity.z;
      envPlayer.speed = Math.hypot(controller.velocity.x, controller.velocity.z);
      envPlayer.inWater = lastState.inWater;
      envPlayer.waterDepth = lastState.waterDepth;
    } else {
      envPlayer.x = camera.position.x;
      envPlayer.y = camera.position.y - 1.72;
      envPlayer.z = camera.position.z;
      envPlayer.vx = 0;
      envPlayer.vz = 0;
      envPlayer.speed = 0;
      envPlayer.inWater = false;
      envPlayer.waterDepth = 0;
    }
    const regionWind = env.sampleRegionWind(envPlayer.x, envPlayer.z);
    envSnap = env.update(dt, elapsed, camera, envPlayer, regionWind);
    // 兼容旧 windUniforms（如果有尚未迁移的材质读取它，仍与统一风场同步）
    windUniforms.uTime.value = elapsed;
    windUniforms.uWind.value = clamp(0.5 + envSnap.wind.sway * 0.62, 0.4, 1.45);

    // 天气过渡到新目标时提示一次
    if (envSnap.weather.target !== lastWeatherTarget) {
      lastWeatherTarget = envSnap.weather.target;
      if (started && !paused) {
        const info = WEATHER_INFO[lastWeatherTarget];
        hud.showToast(`天气变化 · ${info.name}`, `${info.en} — ${WEATHER_HINTS[lastWeatherTarget]}`, 3400);
      }
    }

    // 把统一天气状态交给天空系统（若 sky 尚未实现 setWeather 则由主循环做等价修正）
    const skyWeather = sky as unknown as { setWeather?: (w: { cloudCover: number; rain: number; fog: number; dim: number }) => void };
    if (skyWeather.setWeather) skyWeather.setWeather(envSnap.weather);
    sky.update(dt, camera, focusTmp, elapsed);
    const ss = sky.current;
    if (!skyWeather.setWeather) applyWeatherFallback(ss, envSnap.weather);
    // 针叶树冠专用着色器的光照与雾参数
    coniferLightUniforms.uSunDir.value.copy(ss.sunDir);
    coniferLightUniforms.uSunColor.value.copy(ss.sunColor).multiplyScalar(ss.sunIntensity * 0.34);
    coniferLightUniforms.uHemiSky.value.copy(ss.hemiSky).multiplyScalar(ss.hemiIntensity * 2.4);
    coniferLightUniforms.uHemiGround.value.copy(ss.hemiGround).multiplyScalar(ss.hemiIntensity * 2.4);
    coniferLightUniforms.uFogColor.value.copy(ss.fogColor);
    coniferLightUniforms.uFogDensity.value = ss.fogDensity;
    coniferLightUniforms.uCamPos.value.copy(camera.position);
    terrain.uniforms.uTime.value = elapsed;
    terrain.uniforms.uDapple.value = ss.dapple;
    terrain.uniforms.uDappleTint.value.copy(ss.dappleTint);

    forest.update(camera.position, elapsed);
    streaming.update(camera, dt);

    // 选择本帧的平面反射高度：靠近水潭时使用水潭平面，靠近河流时使用玩家附近河面高度
    {
      const cInf = river.query(camera.position.x, camera.position.z);
      const cpm = poolMetric(camera.position.x, camera.position.z);
      const poolGap = Math.max(0, cpm.r - (cpm.edge + 2.4));
      const riverGap = Math.max(0, cInf.dist - cInf.halfWidth * 1.05);
      // 视野前方 22m 处探测河面：判断画面中是否能看到河段，并以该处水面高度作为镜面
      const probeX = camera.position.x + fwdTmp.x * 22;
      const probeZ = camera.position.z + fwdTmp.z * 22;
      const aInf = river.query(probeX, probeZ);
      const aSample = river.sample(aInf.t);
      const aDx = aSample.x - camera.position.x;
      const aDz = aSample.z - camera.position.z;
      const aLen = Math.hypot(aDx, aDz) || 1;
      riverAheadDot = (fwdTmp.x * aDx + fwdTmp.z * aDz) / aLen;
      const riverGapAhead = Math.max(0, aInf.dist - aInf.halfWidth * 1.05);
      poolGapNow = poolGap;
      riverGapNow = Math.min(riverGap, riverGapAhead);
      if (poolGap <= 28 || poolGap <= riverGap + 5) {
        reflectPlaneY = POOL.waterY;
        poolPlanarValid = true;
      } else {
        reflectPlaneY = aInf.surfaceY;
        poolPlanarValid = false;
      }
      pipeline!.setReflectionPlane(reflectPlaneY);
    }
    // --- 玩家涉水涟漪 / 入水水花（局部交互，不修改几何，遵守水体边界）---
    {
      const inWaterNow = started && !paused && envPlayer.inWater && envPlayer.waterDepth > 0.12;
      if (inWaterNow && envPlayer.speed > 0.45) {
        wadeAccum += envPlayer.speed * dt;
        const stride = envPlayer.speed > 6 ? 0.52 : 0.7;
        if (wadeAccum >= stride) {
          wadeAccum = 0;
          const amp = 0.32 + clamp(envPlayer.speed / 8.4, 0, 1) * 0.42 + clamp(envPlayer.waterDepth, 0, 1.2) * 0.2;
          env.triggerRipple(envPlayer.x + (Math.random() - 0.5) * 0.3, envPlayer.z + (Math.random() - 0.5) * 0.3, amp);
        }
      } else {
        wadeAccum = Math.min(wadeAccum, 0.35);
      }
      if (inWaterNow && !wasInWater) env.triggerRipple(envPlayer.x, envPlayer.z, 1.15);
      wasInWater = inWaterNow;
    }
    water.update(ss, pipeline!, camera, elapsed, reflectPlaneY, poolPlanarValid);
    waterfall.update(ss, pipeline!, camera, elapsed);
    rocks.update(elapsed);
    atmosphere.update(ss, camera, elapsed, dt);
    weatherFx.update(camera, elapsed, dt);

    // 镜面反射仅在靠近水体且水体位于视野内时启用（降低 GPU 负载）
    camFwdTmp.set(0, 0, -1).applyQuaternion(camera.quaternion);
    let waterDot = 0;
    if (poolPlanarValid) {
      const dx = POOL.x - camera.position.x;
      const dz = POOL.z - camera.position.z;
      const dl = Math.hypot(dx, dz) || 1;
      waterDot = (camFwdTmp.x * dx + camFwdTmp.z * dz) / dl;
    } else {
      waterDot = riverAheadDot;
    }
    const reflectionOn = poolPlanarValid
      ? poolGapNow < 34 && waterDot > -0.12
      : riverGapNow < 40 && waterDot > 0.05;

    // 阴影按需刷新：仅在摄像机明显移动、时段切换或长时间兜底时重绘（静止时不再周期性重渲，避免卡顿尖峰）
    const shadowMoved = Math.hypot(camera.position.x - lastShadowX, camera.position.z - lastShadowZ) > 4.2;
    const shadowKey = currentTime;
    const shadowWanted =
      frameCount < 3 ||
      shadowMoved ||
      shadowKey !== lastShadowKey ||
      elapsed - lastShadowTime > 12.0;
    if (shadowWanted) {
      lastShadowX = camera.position.x;
      lastShadowZ = camera.position.z;
      lastShadowTime = elapsed;
      lastShadowKey = shadowKey;
      shadowForceCounter++;
    }
    const renderT0 = performance.now();
    const cpuUpdateMs = renderT0 - frameT0;
    pipeline!.render(elapsed, ss, reflectionOn, shadowWanted);
    const renderCpuMs = performance.now() - renderT0;
    cpuUpdateEma = lerp(cpuUpdateEma, cpuUpdateMs, 0.08);
    renderCpuEma = lerp(renderCpuEma, renderCpuMs, 0.08);

    // --- 音频距离感 ---
    {
      const info = river.query(camera.position.x, camera.position.z);
      const edge = info.halfWidth * 1.05;
      const riverProx = clamp(1 - smoothstep(edge, edge + 22, info.dist - edge), 0, 1);
      const pm = poolMetric(camera.position.x, camera.position.z);
      const poolProx = clamp(1 - smoothstep(pm.edge, pm.edge + 16, pm.r - pm.edge), 0, 1);
      const wfDist = Math.hypot(camera.position.x - waterfall.basePosition.x, camera.position.z - waterfall.basePosition.z);
      const fallProx = Math.pow(clamp(1 - (wfDist - 8) / 78, 0, 1), 1.35);
      audioEngine.updateProximity(Math.max(riverProx * 0.85, poolProx * 0.8), fallProx, elapsed);
      const ae = audioEngine as unknown as { update?: (dt: number, elapsed: number, info: typeof audioInfo) => void };
      if (ae.update) {
        camera.getWorldDirection(fwdTmp);
        const me = camera.matrixWorld.elements;
        audioInfo.env = envSnap;
        audioInfo.listenerX = camera.position.x;
        audioInfo.listenerY = camera.position.y;
        audioInfo.listenerZ = camera.position.z;
        audioInfo.forwardX = fwdTmp.x;
        audioInfo.forwardY = fwdTmp.y;
        audioInfo.forwardZ = fwdTmp.z;
        audioInfo.upX = me[4];
        audioInfo.upY = me[5];
        audioInfo.upZ = me[6];
        audioInfo.playerX = envPlayer.x;
        audioInfo.playerY = envPlayer.y;
        audioInfo.playerZ = envPlayer.z;
        audioInfo.playerVx = envPlayer.vx;
        audioInfo.playerVz = envPlayer.vz;
        audioInfo.speed = envPlayer.speed;
        audioInfo.inWater = envPlayer.inWater;
        audioInfo.waterDepth = envPlayer.waterDepth;
        audioInfo.region = currentRegion ?? 'meadow';
        ae.update(dt, elapsed, audioInfo);
      }
    }

    // --- HUD 环境指示（天气 + 风力，约 5Hz 刷新，仅在变化时改 DOM）---
    envUiTimer -= dt;
    if (envUiTimer <= 0) {
      envUiTimer = 0.2;
      const key = envSnap.weather.target + '|' + envSnap.wind.level;
      if (key !== envLastLevel) {
        envLastLevel = key;
        hud.setEnv(envSnap.weather.target, envSnap.wind.levelName, envSnap.wind.level);
      }
    }

    // --- HUD ---
    regionTimer -= dt;
    if (regionTimer <= 0) {
      regionTimer = 0.2;
      const reg = regionAt(camera.position.x, camera.position.z);
      if (reg.id !== currentRegion) {
        const isNew = !visited.has(reg.id);
        currentRegion = reg.id;
        visited.add(reg.id);
        hud.setRegion(reg.id, true);
        if (started && !paused) {
          const info = BIOME_INFO[reg.id];
          // 跳过刚进入时的草甸重复提示
          if (!(isNew && reg.id === 'meadow' && visited.size <= 1)) {
            hud.showToast(`${isNew ? '新发现 · ' : '进入 · '}${info.name}`, `${info.en} — ${info.desc}`, 3600);
          }
        }
      }
    }
    // 小地图与罗盘文字按 ~10Hz 刷新（避免每帧重绘 Canvas 与修改 DOM 文本拖慢帧率）
    minimapTimer -= dt;
    if (minimapTimer <= 0) {
      minimapTimer = 0.1;
      if (hud.isHudVisible()) hud.updateMinimap(camera.position.x, camera.position.z, controller.yaw);
    }
    statTimer -= dt;
    if (statTimer <= 0) {
      statTimer = 0.3;
      hud.setStats(fpsSmooth, renderer.info.render.calls, camera.fov);
    }
    if (perfPanelOn) {
      perfUiTimer -= dt;
      if (perfUiTimer <= 0) {
        perfUiTimer = 0.25;
        hud.updatePerf(gatherPerf());
      }
    }

    // --- 自适应分辨率：帧率持续偏低时每 2 秒降一档（最低 1.0）---
    perfTimer += dt;
    if (elapsed > 4.0 && perfTimer > 2.0) {
      if (fpsSmooth < 31 && pixelRatio > 1.001) {
        pixelRatio = Math.max(1.0, pixelRatio - 0.25);
        applySize();
        degraded = true;
      }
      perfTimer = 0;
    }
  };

  // 移除 warm 中在 elapsed 声明前调用的问题：给 water.update 传入合法 camera / pipeline（已声明）
  // 标记就绪
  hud.setLoading(1, '森林已苏醒', '欢迎来到幽林秘境。');
  await tick();
  hud.finishLoading();
  hud.setRegion('meadow', false);
  currentRegion = 'meadow';
  hud.setTime('dawn');
  sky.setPreset('dawn', true);
  // 将相机置于出生点再开始循环（warm 调用后重新设置）
  camera.position.set(WORLD.spawn.x, heightAt(WORLD.spawn.x, WORLD.spawn.z) + 1.72, WORLD.spawn.z);
  camera.rotation.set(WORLD.spawn.pitch, WORLD.spawn.yaw, 0);
  camera.updateMatrixWorld(true);
  lastNow = performance.now();
  window.setTimeout(() => hud.showStart(false), 500);
  if (params.get('debug') === 'water') setWaterDebug(true);
  if (params.get('perf') === '1' || params.get('perf') === 'hud') setPerfPanel(true);
  {
    const wp = params.get('weather');
    if (wp === 'sunny' || wp === 'cloudy' || wp === 'fog' || wp === 'rain') {
      env.setWeather(wp, true);
      lastWeatherTarget = wp;
    }
    if (params.get('wind') === 'gust') env.forceGust(1.0);
  }
  requestAnimationFrame(frame);

  // ---------------------------------------------------------------------
  // 调试接口（控制台 / 自动化测试）
  // ---------------------------------------------------------------------
  const debug = {
    ready: true,
    scene,
    camera,
    renderer,
    sky,
    pipeline,
    terrain,
    water,
    waterfall,
    rocks,
    forest,
    undergrowth,
    vines,
    atmosphere,
    weatherFx,
    streaming,
    controller,
    env,
    audio: audioEngine,
    hud,
    colliders,
    info: {
      trees: forest.treeCount,
      snags: forest.snagCount,
      stumps: forest.stumpCount,
      logs: forest.logCount,
      boulders: rocks.boulderCount,
      pebbles: rocks.pebbleCount,
      vines: vines.count,
      undergrowth: undergrowth.counts,
    },
    getStats: () => ({
      fps: fpsSmooth,
      frameMs: frameMsEma,
      cpuUpdateMs: cpuUpdateEma,
      renderCpuMs: renderCpuEma,
      calls: renderer.info.render.calls,
      triangles: renderer.info.render.triangles,
      geometries: renderer.info.memory.geometries,
      textures: renderer.info.memory.textures,
      pixelRatio,
      pos: { x: camera.position.x, y: camera.position.y, z: camera.position.z },
      region: currentRegion,
      started,
      paused,
      elapsed,
      width: pipeline!.width,
      height: pipeline!.height,
    }),
    getPerfStats: () => {
      const p = gatherPerf();
      return {
        fps: +p.fps.toFixed(2),
        frameMs: +p.frameMs.toFixed(2),
        cpuMs: +p.cpuUpdateMs.toFixed(2),
        renderCpuMs: +p.renderCpuMs.toFixed(2),
        calls: p.calls,
        triangles: p.triangles,
        gpuSupported: p.gpuSupported,
        gpuEnabled: p.gpuEnabled,
        gpuMs: p.gpuEnabled ? p.gpuTotalMs : null,
        gpuPasses: p.gpuPasses,
        passes: pipeline!.frameStats.passes,
        chunksVisible: p.chunksVisible,
        chunksLoaded: p.chunksLoaded,
        chunksTotal: p.chunksTotal,
        pendingBuilds: p.pendingBuilds,
        lod: { lod0: p.lod0, lod1: p.lod1, lod2: p.lod2 },
        lodChunks: { lod0: p.lodChunks0, lod1: p.lodChunks1, lod2: p.lodChunks2 },
        waterBodies: p.waterBodies,
        waterMeshes: p.waterMeshes,
        waterfallParts: p.waterfallParts,
        particles: p.particles,
        memMB: +p.memMB.toFixed(2),
        jsHeapMB: +p.jsHeapMB.toFixed(1),
        geometries: p.geometries,
        textures: p.textures,
        programs: p.programs,
        width: p.width,
        height: p.height,
        pixelRatio: p.pixelRatio,
        env: {
          weather: envSnap.weather.target,
          weatherKind: envSnap.weather.kind,
          transitioning: envSnap.weather.transitioning,
          weatherAuto: envSnap.weather.auto,
          cloudCover: +envSnap.weather.cloudCover.toFixed(3),
          rain: +envSnap.weather.rain.toFixed(3),
          fog: +envSnap.weather.fog.toFixed(3),
          wetness: +envSnap.weather.wetness.toFixed(3),
          dim: +envSnap.weather.dim.toFixed(3),
          windStrength: +envSnap.wind.strength.toFixed(3),
          windBase: +envSnap.wind.base.toFixed(3),
          windGust: +envSnap.wind.gust.toFixed(3),
          windLevel: envSnap.wind.level,
          windDirX: +envSnap.wind.dirX.toFixed(3),
          windDirZ: +envSnap.wind.dirZ.toFixed(3),
          regionWind: +envSnap.regionWind.toFixed(3),
          fallsProximity: +envSnap.fallsProximity.toFixed(3),
        },
        streaming: { ...streaming.stats, lod: { ...streaming.stats.lod }, lodChunks: { ...streaming.stats.lodChunks } },
      };
    },
    setPerfPanel: (on: boolean) => setPerfPanel(on),
    setTime: (id: TimeOfDay, instant = true) => {
      sky.setPreset(id, instant);
      currentTime = id;
      hud.setTime(id);
      audioEngine.setTimeOfDay(id);
    },
    enter: () => enterForest(),
    teleport: (x: number, z: number, yaw: number, pitch = 0) => {
      started = true;
      paused = false;
      hud.hideStart();
      controller.enabled = true;
      controller.freeMove = true;
      controller.teleport(x, z, yaw, pitch);
    },
    lookAt: (x: number, z: number, tx: number, tz: number, pitch = 0) => {
      started = true;
      paused = false;
      hud.hideStart();
      controller.enabled = true;
      controller.freeMove = true;
      controller.teleportLookAt(x, z, tx, tz, pitch);
    },
    lookAtWithY: (x: number, z: number, tx: number, ty: number, tz: number) => {
      started = true;
      paused = false;
      hud.hideStart();
      controller.enabled = true;
      controller.freeMove = true;
      const cx = camera.position.x;
      const cz = camera.position.z;
      void cx;
      void cz;
      controller.teleport(x, z, 0, 0);
      const px = controller.position.x;
      const pz = controller.position.z;
      const eyeY = controller.position.y + controller.eyeHeight;
      const dx = tx - px;
      const dy = ty - eyeY;
      const dz = tz - pz;
      const yaw = Math.atan2(-dx, -dz);
      const pitch = Math.atan2(dy, Math.hypot(dx, dz));
      controller.teleport(x, z, yaw, pitch);
    },
    setHud: (visible: boolean) => {
      hud.setHudVisible(visible);
    },
    hideStart: () => hud.hideStart(),
    showStart: (pausedMode = true) => {
      paused = pausedMode;
      controller.enabled = false;
      hud.showStart(pausedMode);
    },
    setFreeze: (v: boolean) => {
      debugFreeze = v;
    },
    setWaterDebug: (on: boolean) => setWaterDebug(on),
    getWaterAudit: () => ({
      water: water.audit(),
      waterfall: waterfall.audit(),
    }),
    setWeather: (kind: WeatherKind, instant = false) => {
      env.setWeather(kind, instant, 7.5);
      if (instant) lastWeatherTarget = kind;
    },
    cycleWeather: () => cycleWeather(),
    forceGust: (amp = 0.82) => env.forceGust(amp),
    setWeatherAuto: (on: boolean) => {
      env.weatherAuto = on;
    },
    setWind: (v: number | null) => env.setWindOverride(v),
    forceLocalGust: (peak = 0.9) => env.forceLocalGust(peak),
    getEnv: () => ({
      weather: { ...envSnap.weather },
      wind: { ...envSnap.wind },
      regionWind: envSnap.regionWind,
      fallsProximity: envSnap.fallsProximity,
      time: envSnap.time,
    }),
    setCameraPose: (x: number, y: number, z: number, yaw: number, pitch: number) => {
      // 自由相机：关闭玩家控制，直接摆位（用于截图 / 调试）
      started = true;
      paused = true;
      hud.hideStart();
      controller.enabled = false;
      camera.position.set(x, y, z);
      camera.rotation.set(pitch, yaw, 0);
      camera.updateMatrixWorld(true);
    },
  };
  (window as unknown as { __forest: typeof debug }).__forest = debug;
}

function showFatal(title: string, detail?: unknown) {
  const el = document.getElementById('fatal');
  const loading = document.getElementById('loading');
  if (loading) loading.style.display = 'none';
  if (!el) return;
  el.classList.remove('hidden');
  el.innerHTML = `<div><h2>${title}</h2><p>${typeof detail === 'string' ? detail : detail instanceof Error ? detail.message : '请刷新页面重试，或更换支持 WebGL2 的浏览器。'}</p></div>`;
}

boot().catch((err) => {
  console.error(err);
  showFatal('森林生成时遇到了问题', err);
});
