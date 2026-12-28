/**
 * 端到端冒烟测试：加载场景、进入探索、移动/视野/时刻/静音/HUD/碰撞/音效接口。
 * 运行：node scripts/smoke.mjs [url]
 */
import { chromium } from 'playwright-core';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const url = process.argv[2] || 'http://localhost:5173/?dpr=1';
const exeCandidates = [
  process.env.CHROME_PATH,
  path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const exe = exeCandidates.find((p) => fs.existsSync(p));
if (!exe) { console.error('找不到 Chrome/Chromium，请设置 CHROME_PATH'); process.exit(2); }

const browser = await chromium.launch({
  executablePath: exe,
  headless: true,
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
const warnings = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
  else if (m.type() === 'warning') warnings.push(m.text());
});
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));

fs.mkdirSync('screenshots', { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__forest && window.__forest.ready, null, { timeout: 90000 });
const loadMs = Date.now() - t0;
await page.waitForTimeout(1200);

const info = await page.evaluate(() => window.__forest.info);
check('场景加载完成', true, `${loadMs} ms；树 ${info.trees}、岩石 ${info.boulders}、草 ${info.undergrowth.grass}、花 ${info.undergrowth.flowers}、蕨 ${info.undergrowth.ferns}`);
check('游戏元素数量充足', info.trees > 500 && info.boulders > 250 && info.undergrowth.grass > 30000 && info.undergrowth.flowers > 3000 && info.vines > 40);
check('启动界面可见', await page.locator('#start').evaluate((el) => !el.classList.contains('hidden') && getComputedStyle(el).opacity !== '0'));

// 选择黄昏预览后再切回清晨
await page.locator('#start-time-picker .time-card[data-time="dusk"]').click();
await page.waitForTimeout(350);
let preset = await page.evaluate(() => window.__forest.sky.preset);
check('开始界面可预览黄昏时段', preset === 'dusk');
await page.screenshot({ path: 'screenshots/smoke_start_dusk.png' });
await page.locator('#start-time-picker .time-card[data-time="dawn"]').click();
await page.waitForTimeout(300);

// 进入森林
await page.locator('#btn-enter').click();
await page.waitForTimeout(1600);
let st = await page.evaluate(() => {
  const f = window.__forest;
  return { started: f.getStats().started, paused: f.getStats().paused, audio: f.audio.ready, startHidden: document.getElementById('start').classList.contains('hidden'), hudVisible: !document.getElementById('hud').classList.contains('hidden'), pos: { ...f.getStats().pos }, freeMove: f.controller.freeMove, locked: f.controller.locked };
});
check('点击后进入森林（overlay 隐藏）', st.started && st.startHidden, JSON.stringify({ paused: st.paused, locked: st.locked, freeMove: st.freeMove }));
check('HUD 显示', st.hudVisible);
check('音频引擎已启动', st.audio);

// 确保可控制（若 pointer lock 未获取则 freeMove 生效）
await page.evaluate(() => { const c = window.__forest.controller; if (!c.locked) c.freeMove = true; });
const p0 = await page.evaluate(() => ({ ...window.__forest.getStats().pos }));
await page.keyboard.down('KeyW');
await page.waitForTimeout(1300);
await page.keyboard.up('KeyW');
await page.waitForTimeout(250);
const p1 = await page.evaluate(() => ({ ...window.__forest.getStats().pos }));
const moved = Math.hypot(p1.x - p0.x, p1.z - p0.z);
check('W 键向前移动并贴合地形', moved > 2.0 && Math.abs(p1.y - p0.y) < 2.5, `位移 ${moved.toFixed(2)} m`);

// Shift 疾行
await page.keyboard.down('ShiftLeft');
await page.keyboard.down('KeyD');
await page.waitForTimeout(900);
await page.keyboard.up('KeyD');
await page.keyboard.up('ShiftLeft');
await page.waitForTimeout(200);
const p2 = await page.evaluate(() => ({ ...window.__forest.getStats().pos }));
const moved2 = Math.hypot(p2.x - p1.x, p2.z - p1.z);
check('Shift + D 侧向疾行', moved2 > 2.2, `位移 ${moved2.toFixed(2)} m`);

// 滚轮缩放 FOV
const fov0 = await page.evaluate(() => window.__forest.camera.fov);
await page.mouse.move(720, 450);
await page.mouse.wheel(0, -320);
await page.waitForTimeout(450);
const fov1 = await page.evaluate(() => window.__forest.camera.fov);
check('滚轮调整视野 FOV', Math.abs(fov1 - fov0) > 1.5, `${fov0.toFixed(1)}° → ${fov1.toFixed(1)}°`);

// 时刻切换快捷键
await page.keyboard.press('Digit2');
await page.waitForTimeout(300);
preset = await page.evaluate(() => window.__forest.sky.preset);
check('数字键 2 切换到正午', preset === 'noon');
await page.keyboard.press('KeyT');
await page.waitForTimeout(300);
preset = await page.evaluate(() => window.__forest.sky.preset);
check('T 键循环到黄昏', preset === 'dusk');
await page.keyboard.press('Digit1');
await page.waitForTimeout(300);
preset = await page.evaluate(() => window.__forest.sky.preset);
check('数字键 1 回到清晨', preset === 'dawn');

// 音频设置存在且可静音
await page.keyboard.press('KeyM');
await page.waitForTimeout(250);
const muted = await page.evaluate(() => window.__forest.audio.isMuted);
check('M 键切换静音', muted === true);
await page.keyboard.press('KeyM');
await page.waitForTimeout(200);

// HUD 隐藏/显示
await page.keyboard.press('KeyH');
await page.waitForTimeout(300);
let hudHidden = await page.evaluate(() => document.getElementById('hud').classList.contains('hidden'));
check('H 键隐藏 HUD', hudHidden);
await page.keyboard.press('KeyH');
await page.waitForTimeout(200);

// 区域切换 + 新发现提示
await page.evaluate(() => window.__forest.lookAt(-80, 50, -102, 30, 0.05));
await page.waitForTimeout(900);
const regionInfo = await page.evaluate(() => ({ region: window.__forest.getStats().region, name: document.getElementById('region-name').textContent, toast: document.getElementById('toast').classList.contains('show') }));
check('进入古树区域并更新 HUD/提示', regionInfo.region === 'ancient' && regionInfo.name === '古树圣地', JSON.stringify(regionInfo));

// 碰撞：面向古树树干直行不应穿过
await page.evaluate(() => { window.__forest.lookAt(-88, 30, -102, 30, 0.0); const c = window.__forest.controller; c.freeMove = true; });
await page.waitForTimeout(300);
await page.keyboard.down('KeyW');
await page.waitForTimeout(2200);
await page.keyboard.up('KeyW');
await page.waitForTimeout(200);
const anc = await page.evaluate(() => ({ ...window.__forest.getStats().pos }));
const distAnc = Math.hypot(anc.x + 102, anc.z - 30);
check('古树树干碰撞阻挡', distAnc > 6.2, `距古树中心 ${distAnc.toFixed(2)} m`);

// 瀑布区域 + 靠近后水雾增强
await page.evaluate(() => { window.__forest.lookAt(-41, -97, -42, -140, 0.12); const c = window.__forest.controller; c.freeMove = true; });
await page.waitForTimeout(1200);
const falls = await page.evaluate(() => ({ region: window.__forest.getStats().region, toast: document.getElementById('toast').classList.contains('show'), name: document.getElementById('region-name').textContent }));
check('抵达瀑布水潭区域', falls.region === 'falls', JSON.stringify(falls));
await page.screenshot({ path: 'screenshots/smoke_falls.png' });

// 回到出生点
await page.keyboard.press('KeyR');
await page.waitForTimeout(900);
const home = await page.evaluate(() => ({ ...window.__forest.getStats().pos, region: window.__forest.getStats().region }));
check('R 键回到出生点', Math.hypot(home.x - 38, home.z - 144) < 1.5 && home.region === 'meadow', JSON.stringify({ x: +home.x.toFixed(1), z: +home.z.toFixed(1), region: home.region }));
await page.waitForTimeout(900);
await page.screenshot({ path: 'screenshots/smoke_home_hud.png' });

// 流式加载与三级 LOD
const streamInfo = await page.evaluate(() => { const s = window.__forest.streaming.stats; return { loaded: s.chunksLoaded, visible: s.chunksVisible, total: s.chunksTotal, lod: s.lod, lodChunks: s.lodChunks, pending: s.pendingBuilds, builds: s.buildsTotal }; });
check('Forest Streaming 加载 Chunk 并分配三级 LOD', streamInfo.loaded >= 9 && streamInfo.loaded <= streamInfo.total && streamInfo.lodChunks.lod0 + streamInfo.lodChunks.lod1 + streamInfo.lodChunks.lod2 > 0, JSON.stringify(streamInfo));

// 统一 Environment Controller：风场 / 天气平滑切换 / 阵风 / 雨丝 / HUD 指示
const env0 = await page.evaluate(() => { const f = window.__forest; const e = f.getEnv(); return { hasEnv: !!f.env, wind: e.wind, weather: e.weather, rainVis: f.weatherFx.group.visible, wfParticles: f.weatherFx.particleCount }; });
check('统一 Environment Controller 运行（风场 + 天气状态）', env0.hasEnv && env0.wind.strength > 0.05 && env0.wind.strength < 1.6 && env0.weather.kind === 'sunny' && env0.rainVis === false && env0.wfParticles > 500, JSON.stringify({ wind: +env0.wind.strength.toFixed(2), level: env0.wind.level, weather: env0.weather.kind, rainParticles: env0.wfParticles }));

await page.keyboard.press('KeyB');
await page.waitForTimeout(650);
const wTarget = await page.evaluate(() => { const e = window.__forest.getEnv(); return { target: e.weather.target, transitioning: e.weather.transitioning }; });
await page.evaluate(() => window.__forest.setWeather('rain', true));
await page.waitForTimeout(950);
const rainInfo = await page.evaluate(() => { const f = window.__forest; const e = f.getEnv(); return { rain: e.weather.rain, wetness: e.weather.wetness, rainVis: f.weatherFx.group.visible, pill: document.getElementById('env-weather').textContent, fog: f.sky.current.fogDensity, sun: f.sky.current.sunIntensity, particles: f.getPerfStats().particles }; });
await page.evaluate(() => window.__forest.setWeather('sunny', true));
await page.waitForTimeout(1100);
const sunnyInfo = await page.evaluate(() => ({ rainVis: window.__forest.weatherFx.group.visible, pill: document.getElementById('env-weather').textContent }));
check('天气平滑切换 / 小雨雨丝 / 光照与雾响应', wTarget.target === 'cloudy' && wTarget.transitioning === true && rainInfo.rain > 0.95 && rainInfo.wetness > 0.2 && rainInfo.rainVis === true && rainInfo.pill === '小雨' && rainInfo.sun < 5.0 && rainInfo.fog > 0.003 && rainInfo.particles > 2000 && sunnyInfo.rainVis === false && sunnyInfo.pill === '晴朗', JSON.stringify({ wTarget, rain: +rainInfo.rain.toFixed(2), wet: +rainInfo.wetness.toFixed(2), sun: +rainInfo.sun.toFixed(2), fog: +rainInfo.fog.toFixed(4), particles: rainInfo.particles, sunny: sunnyInfo }));

await page.keyboard.press('KeyV');
await page.waitForTimeout(950);
const gustInfo = await page.evaluate(() => { const e = window.__forest.getEnv(); return { gust: e.wind.gust, strength: e.wind.strength }; });
check('阵风调度（V 键）驱动统一风场', gustInfo.gust > 0.12 && gustInfo.strength > 0.55, JSON.stringify({ gust: +gustInfo.gust.toFixed(2), strength: +gustInfo.strength.toFixed(2) }));

// 分层空间音频 + 脚步
const audioS0 = await page.evaluate(() => { const a = window.__forest.audio; return { ready: a.ready, st: a.getState() }; });
await page.keyboard.down('KeyW');
await page.waitForTimeout(1400);
await page.keyboard.up('KeyW');
await page.waitForTimeout(300);
const audioS1 = await page.evaluate(() => window.__forest.audio.getState());
const audioOk = audioS0.ready && audioS0.st.usingEnv === true && Number(audioS1.steps) > Number(audioS0.st.steps) && Number(audioS0.st.fallsLayers) === 3 && Number(audioS0.st.riverSegments) >= 6 && Number(audioS0.st.species) >= 6 && typeof audioS1.ground === 'string' && audioS1.lastFoot !== 'none';
check('分层 3D 空间音频运行（脚步 / 鸟鸣 / 事件 / 声源）', audioOk, JSON.stringify({ steps: `${audioS0.st.steps}→${audioS1.steps}`, ground: audioS1.ground, lastFoot: audioS1.lastFoot, birds: audioS1.birds, events: audioS1.events, voices: audioS1.activeVoices, layers: { falls: audioS0.st.fallsLayers, riverSeg: audioS0.st.riverSegments, species: audioS0.st.species } }));

// 草地风场重构：每顶点独立参数（aGust/aFlex）+ 多尺度风场 + 局地阵风前沿
const grassWind = await page.evaluate(() => {
  const f = window.__forest;
  let meshes = 0, verts = 0, minPhase = 1, maxPhase = 0, phases = new Set(), sampleGust = null, sampleFlex = null;
  f.streaming.group.traverse((o) => {
    if (!o.isMesh) return;
    const g = o.geometry;
    const ga = g.getAttribute('aGust');
    const fa = g.getAttribute('aFlex');
    if (!ga || !fa) return;
    meshes++;
    verts += ga.count;
    for (let i = 0; i < ga.count; i += Math.max(1, Math.floor(ga.count / 400))) {
      const p = ga.getX(i);
      if (p < minPhase) minPhase = p;
      if (p > maxPhase) maxPhase = p;
      phases.add(Math.round(p * 1000));
    }
    if (!sampleGust) {
      sampleGust = Array.from(ga.array.slice(0, 4)).map((v) => +v.toFixed(3));
      sampleFlex = Array.from(fa.array.slice(0, 4)).map((v) => +v.toFixed(3));
    }
  });
  return { meshes, verts, phases: phases.size, span: +(maxPhase - minPhase).toFixed(3), sampleGust, sampleFlex };
});
check('草地风场重构：每叶独立参数（aGust/aFlex）已烘焙进流式网格', grassWind.meshes >= 20 && grassWind.verts > 50000 && grassWind.phases >= 30 && grassWind.span > 0.8 && grassWind.sampleGust[3] > 0.05, JSON.stringify(grassWind));

// 局地阵风：清除自动调度后手动触发，检查前沿传播包络
const localGustInfo = await page.evaluate(async () => {
  const f = window.__forest;
  const env = f.env;
  env.localGustTimer = 1e9;
  env.gusts.forEach((g) => (g.active = false));
  f.setWind(0.42);
  await new Promise((r) => setTimeout(r, 500));
  f.forceLocalGust(1.0);
  const samples = [];
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 350));
    const e = f.getEnv();
    samples.push(+e.wind.localGust.toFixed(2));
  }
  return { samples, gust: +f.getEnv().wind.gust.toFixed(2) };
});
const lgMax = Math.max(...localGustInfo.samples);
const lgLast = localGustInfo.samples[localGustInfo.samples.length - 1];
check('局地阵风前沿（传播包络：渐起 → 峰值 → 衰减）', lgMax > 0.5 && localGustInfo.samples[0] > 0.03 && localGustInfo.samples[0] < lgMax && lgLast < lgMax * 0.6, JSON.stringify(localGustInfo));

// 风力分级（微风 / 强风）
const windLevels = await page.evaluate(async () => {
  const f = window.__forest;
  const env = f.env;
  env.localGustTimer = 1e9;
  env.nextGustIn = 1e9;
  env.gustT = -1;
  env.gusts.forEach((g) => (g.active = false));
  f.setWind(0.14);
  await new Promise((r) => setTimeout(r, 1700));
  const calm = f.getEnv().wind;
  f.setWind(0.95);
  await new Promise((r) => setTimeout(r, 1700));
  const strong = f.getEnv().wind;
  f.setWind(null);
  env.localGustTimer = 4.5;
  env.nextGustIn = 6;
  return { calmLevel: calm.level, calmStr: +calm.strength.toFixed(2), strongLevel: strong.level, strongStr: +strong.strength.toFixed(2) };
});
check('统一风力分级（微风 / 强风）同步驱动草地与树林', windLevels.calmLevel === 'breeze' && windLevels.calmStr < 0.36 && windLevels.strongLevel === 'strong' && windLevels.strongStr > 0.78, JSON.stringify(windLevels));

// 水体边界审计
const audit = await page.evaluate(() => window.__forest.getWaterAudit());
check('Water Boundary 审计通过（无穿模 / 无悬空）', audit.water.ok && audit.waterfall.ok, `水体问题 ${audit.water.totalIssues}，瀑布入岩 ${audit.waterfall.sheetInRock}，落点越界 ${audit.waterfall.baseOutsidePool}`);

// Water Debug Mode（默认关闭，G 切换）
await page.keyboard.press('KeyG');
await page.waitForTimeout(400);
const dbgOn = await page.evaluate(() => ({ on: window.__forest.water.debugEnabled(), layer: window.__forest.pipeline.debugLayer, panel: !!document.getElementById('water-debug-info') }));
await page.screenshot({ path: 'screenshots/smoke_water_debug.png' });
await page.keyboard.press('KeyG');
await page.waitForTimeout(300);
const dbgOff = await page.evaluate(() => ({ on: window.__forest.water.debugEnabled(), layer: window.__forest.pipeline.debugLayer }));
check('Water Debug Mode 默认关闭且可按 G 开关', dbgOn.on && dbgOn.layer === 3 && dbgOn.panel && !dbgOff.on && dbgOff.layer === 0, JSON.stringify({ dbgOn, dbgOff }));

// Performance HUD（F 切换）
await page.keyboard.press('KeyF');
await page.waitForTimeout(700);
const perfOn = await page.evaluate(() => {
  const p = window.__forest.getPerfStats();
  return {
    panel: !document.getElementById('perf-panel').classList.contains('hidden'),
    gpuEnabled: p.gpuEnabled,
    fpsText: document.getElementById('perf-fps').textContent,
    chunksText: document.getElementById('perf-chunks').textContent,
    waterText: document.getElementById('perf-water').textContent,
    hasFields: ['fps', 'frameMs', 'cpuMs', 'renderCpuMs', 'calls', 'triangles', 'chunksVisible', 'chunksLoaded', 'lod', 'lodChunks', 'waterBodies', 'particles', 'memMB'].every((k) => p[k] !== undefined),
    calls: p.calls,
    particles: p.particles,
  };
});
await page.keyboard.press('KeyF');
await page.waitForTimeout(350);
const perfOff = await page.evaluate(() => ({ hidden: document.getElementById('perf-panel').classList.contains('hidden'), gpuEnabled: window.__forest.getPerfStats().gpuEnabled }));
const perfOk = perfOn.panel && perfOn.hasFields && perfOn.calls > 20 && perfOn.particles > 100 && perfOn.fpsText.includes('FPS') && perfOff.hidden === true && perfOff.gpuEnabled === false;
check('Performance HUD 展示完整指标并可关闭', perfOk, JSON.stringify({ panel: perfOn.panel, fields: perfOn.hasFields, fps: perfOn.fpsText, calls: perfOn.calls, particles: perfOn.particles, hiddenAfter: perfOff.hidden, gpuAfter: perfOff.gpuEnabled }));

// 性能统计
const stats = await page.evaluate(() => window.__forest.getStats());
check('渲染统计可用', stats.calls > 50 && stats.triangles > 100000, `draw calls ${stats.calls}, triangles ${stats.triangles}, fps(headless) ${stats.fps.toFixed(1)}`);

check('无页面异常/控制台错误', errors.length === 0, errors.slice(0, 3).join(' | '));
const relevantWarnings = warnings.filter((w) => !w.includes('Multiple instances of Three.js'));
check('无着色器/WebGL 警告', relevantWarnings.length === 0, relevantWarnings.slice(0, 3).join(' | '));

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
process.exit(failed.length ? 1 : 0);
