/**
 * 自动性能测试：在多个典型场景下测量真实 rAF 帧率、帧时间、Draw Calls、三角形、
 * CPU 更新耗时、GPU 耗时（若驱动支持）以及流式加载 / LOD 统计。
 * 用法：node scripts/perf-test.mjs [url] [--out docs/perf-results.json] [--seconds 4]
 */
import { chromium } from 'playwright-core';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const args = process.argv.slice(2);
const url = args.find((a) => a.startsWith('http')) || 'http://localhost:5173/?dpr=1';
const outIdx = args.indexOf('--out');
const outPath = outIdx >= 0 ? args[outIdx + 1] : 'docs/perf-results.json';
const secIdx = args.indexOf('--seconds');
const seconds = secIdx >= 0 ? Number(args[secIdx + 1]) : 4;
const exeCandidates = [
  process.env.CHROME_PATH,
  path.join(os.homedir(), 'Library/Caches/ms-playwright/chromium-1255/chrome-mac-x64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const exe = exeCandidates.find((p) => fs.existsSync(p));
if (!exe) { console.error('找不到 Chrome/Chromium'); process.exit(2); }

const browser = await chromium.launch({
  executablePath: exe,
  headless: true,
  args: ['--enable-webgl', '--ignore-gpu-blocklist', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

await page.goto(url, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__forest && window.__forest.ready, null, { timeout: 90000 });
await page.waitForTimeout(1000);
await page.evaluate(() => {
  const f = window.__forest;
  document.getElementById('loading').style.display = 'none';
  f.hud.hideStart();
  f.hud.setHudVisible(false);
  document.getElementById('toast').style.display = 'none';
  f.enter();
  f.controller.freeMove = true;
  f.audio.setMuted(true);
  if (f.setPerfPanel) f.setPerfPanel(true);
  else if (f.pipeline && f.pipeline.gpuProfiler) f.pipeline.gpuProfiler.setEnabled(true);
});

const scenes = [
  { name: '开阔草甸', pose: { look: [38, 144, -42, -150, 0.0] } },
  { name: '森林密集区', pose: { look: [36, -24, 64, -62, 0.04] } },
  { name: '河谷区域', pose: { look: [26, 130, 16, 140, -0.05] } },
  { name: '瀑布水潭', pose: { look: [-24, -102, -44, -126, 0.06] } },
  { name: '原始丛林', pose: { look: [78, 30, 112, 34, 0.03] } },
  { name: '快速旋转视角', special: 'rotate', pose: { look: [38, 144, -42, -150, 0.0] } },
  { name: '连续移动加载', special: 'travel', pose: { look: [38, 144, -42, -150, 0.0] } },
  { name: '小雨河畔', pose: { look: [26, 130, 16, 140] }, env: { weather: 'rain' } },
  { name: '阵风森林', special: 'gust', pose: { look: [36, -24, 64, -62, 0.04] }, env: { weather: 'sunny' } },
];

async function measure(scene) {
  await page.evaluate(({ pose, special, env }) => {
    const f = window.__forest;
    if (window.__benchCancel) window.__benchCancel();
    window.__benchCancel = null;
    if (pose.look) f.lookAt(...pose.look); else f.lookAtWithY(...pose.lookY);
    f.audio.setMuted(true);
    if (f.setWeather) f.setWeather(env && env.weather ? env.weather : 'sunny', true);
    if (f.forceGust && special === 'gust') f.forceGust(0.95);
  }, scene);
  await page.waitForTimeout(1100);
  const res = await page.evaluate(async ({ special, seconds }) => {
    const f = window.__forest;
    let canceled = false;
    window.__benchCancel = () => { canceled = true; };
    // animation hooks for rotate / travel
    let hookId = 0;
    let travelIdx = 0;
    const pathPts = [[38, 144], [22, 120], [4, 86], [-8, 52], [-42, 24], [-74, 38], [-100, 58], [-86, 80], [-52, 96], [-14, 62], [8, 26], [26, 8], [46, -16], [40, -44], [14, -58], [-10, -76], [-34, -96]];
    if (special === 'rotate' || special === 'travel' || special === 'gust') {
      const start = performance.now();
      let lastGust = 0;
      const hook = () => {
        if (canceled) return;
        const t = (performance.now() - start) / 1000;
        if (special === 'gust') {
          if (performance.now() - lastGust > 1900) { lastGust = performance.now(); f.forceGust(0.95); }
          hookId = requestAnimationFrame(hook);
          return;
        }
        if (special === 'rotate') {
          f.controller.yaw = t * 2.2;
          f.controller.pitch = Math.sin(t * 0.9) * 0.12;
        } else {
          // 沿路径平滑移动（约 9 m/s），持续触发 Chunk 加载/回收
          const speed = 9.0;
          const dist = (t * speed) / 6.0 + travelIdx;
          const p = pathPts;
          let total = 0;
          const segs = [];
          for (let i = 0; i < p.length - 1; i++) {
            const l = Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]);
            segs.push(l); total += l;
          }
          let d = (t * speed) % total;
          let k = 0;
          while (k < segs.length - 1 && d > segs[k]) { d -= segs[k]; k++; }
          const u = d / segs[k];
          const x = p[k][0] + (p[k + 1][0] - p[k][0]) * u;
          const z = p[k][1] + (p[k + 1][1] - p[k][1]) * u;
          const nx = p[k + 1][0], nz = p[k + 1][1];
          f.controller.teleport(x, z, Math.atan2(-(nx - x), -(nz - z)), -0.03);
        }
        hookId = requestAnimationFrame(hook);
      };
      hookId = requestAnimationFrame(hook);
    }
    // 等待 1.2 秒稳定（旋转/移动同时进行）
    await new Promise((r) => setTimeout(r, 1200));
    const frames = [];
    const cpuSamples = [];
    const drawSamples = [];
    const triSamples = [];
    const startT = performance.now();
    let last = startT;
    await new Promise((resolve) => {
      const tick = (now) => {
        const dt = now - last;
        last = now;
        if (dt > 0 && dt < 1000) frames.push(dt);
        const st = f.getPerfStats ? f.getPerfStats() : null;
        if (st) {
          cpuSamples.push(st.cpuMs);
          drawSamples.push(st.calls);
          triSamples.push(st.triangles);
        }
        if (now - startT >= seconds * 1000) resolve();
        else requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    cancelAnimationFrame(hookId);
    canceled = true;
    window.__benchCancel = null;
    const sorted = [...frames].sort((a, b) => a - b);
    const avg = frames.reduce((a, b) => a + b, 0) / Math.max(frames.length, 1);
    const p = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] || avg;
    const fpsFrom = (ms) => 1000 / ms;
    const st = f.getPerfStats ? f.getPerfStats() : null;
    const g = f.getStats();
    return {
      frames: frames.length,
      fps: +fpsFrom(avg).toFixed(1),
      frameMsAvg: +avg.toFixed(2),
      frameMsP95: +p(0.95).toFixed(2),
      frameMsP99: +p(0.99).toFixed(2),
      low1Fps: +fpsFrom(p(0.99)).toFixed(1),
      maxMs: +Math.max(...frames).toFixed(2),
      calls: g.calls, triangles: g.triangles, pixelRatio: g.pixelRatio,
      cpuMsAvg: cpuSamples.length ? +(cpuSamples.reduce((a, b) => a + b, 0) / cpuSamples.length).toFixed(2) : null,
      gpuMsAvg: st && st.gpuMs != null ? +st.gpuMs.toFixed(2) : null,
      chunksVisible: st ? st.chunksVisible : null,
      chunksLoaded: st ? st.chunksLoaded : null,
      lod: st ? st.lod : null,
      waterBodies: st ? st.waterBodies : null,
      particles: st ? st.particles : null,
      memMB: st ? st.memMB : null,
      region: g.region,
      gpuPasses: f.pipeline && f.pipeline.gpuProfiler ? f.pipeline.gpuProfiler.getStats() : null,
      passes: f.pipeline ? f.pipeline.frameStats.passes : null,
      env: f.getEnv ? (() => { const e = f.getEnv(); return { weather: e.weather.target, rain: +e.weather.rain.toFixed(2), wetness: +e.weather.wetness.toFixed(2), windStrength: +e.wind.strength.toFixed(2), windGust: +e.wind.gust.toFixed(2), localGust: +e.wind.localGust.toFixed(2), windLevel: e.wind.level, cameraY: +f.camera.position.y.toFixed(2), z: +f.camera.position.z.toFixed(2) }; })() : null,
      audio: f.audio && f.audio.getState ? (() => { const a = f.audio.getState(); return { steps: a.steps, activeVoices: a.activeVoices, birds: a.birds, events: a.events, race: a.rain, region: a.region, ground: a.ground }; })() : null,
    };
  }, { special: scene.special, seconds });
  return res;
}

const device = await page.evaluate(() => {
  const gl = __forest.renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return { renderer: ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'unknown', timerQuery: !!gl.getExtension('EXT_disjoint_timer_query_webgl2'), ua: navigator.userAgent };
});
const loadStart = os.loadavg().map((v) => +v.toFixed(2));
console.log('DEVICE:', JSON.stringify(device));
const results = [];
for (const s of scenes) {
  const m = await measure(s);
  results.push({ scene: s.name, ...m });
  console.log(`${s.name.padEnd(8)} | FPS ${String(m.fps).padStart(5)} | avg ${m.frameMsAvg}ms p95 ${m.frameMsP95} | calls ${m.calls} | tris ${(m.triangles / 1e6).toFixed(2)}M | cpu ${m.cpuMsAvg ?? '-'} | gpu ${m.gpuMsAvg ?? '-'} | passes ${JSON.stringify(m.gpuPasses ? Object.fromEntries(Object.entries(m.gpuPasses.passes).map(([k,v])=>[k, v.ema])) : {})}`);
}
const loadEnd = os.loadavg().map((v) => +v.toFixed(2));
const report = { timestamp: new Date().toISOString(), url, viewport: '1440x900', deviceScaleFactor: 1, device, hostLoadAvg1m: { start: loadStart[0], end: loadEnd[0] }, secondsPerScene: seconds, results, errors };
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log('saved', outPath, 'errors', errors.length);
await browser.close();
