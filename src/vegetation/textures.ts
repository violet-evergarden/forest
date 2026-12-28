import * as THREE from 'three';
import { RNG, clamp, lerp, smoothstep } from '../core/noise';

// ---------------------------------------------------------------------------
// 可平铺的像素噪声
// ---------------------------------------------------------------------------

function pnoise(x: number, y: number, px: number, py: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const x0 = ((ix % px) + px) % px;
  const x1 = (x0 + 1) % px;
  const y0 = ((iy % py) + py) % py;
  const y1 = (y0 + 1) % py;
  const h = (a: number, b: number) => {
    let n = Math.imul(a + 1, 374761393) ^ Math.imul(b + 1, 668265263) ^ Math.imul(seed + 1, 2147483647);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    n ^= n >>> 16;
    return (n >>> 0) / 4294967296;
  };
  return lerp(lerp(h(x0, y0), h(x1, y0), ux), lerp(h(x0, y1), h(x1, y1), ux), uy);
}

/** 可平铺 fbm，输入 u,v ∈ [0,1)，freq 为整数周期 */
function pFbm(u: number, v: number, fx: number, fy: number, oct: number, seed: number, gain = 0.5): number {
  let amp = 0.5;
  let sum = 0;
  let norm = 0;
  let mx = fx;
  let my = fy;
  for (let i = 0; i < oct; i++) {
    sum += amp * pnoise(u * mx, v * my, mx, my, seed + i * 97);
    norm += amp;
    amp *= gain;
    mx *= 2;
    my *= 2;
  }
  return sum / norm;
}

function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

function canvasTex(c: HTMLCanvasElement, opts: { srgb?: boolean; aniso?: number; wrap?: boolean } = {}): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = opts.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
  if (opts.wrap !== false) {
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
  } else {
    t.wrapS = THREE.ClampToEdgeWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
  }
  t.anisotropy = opts.aniso ?? 4;
  t.needsUpdate = true;
  return t;
}

// ---------------------------------------------------------------------------
// 树皮（颜色 + 凹凸）
// ---------------------------------------------------------------------------

function buildBark(maxAniso: number): { map: THREE.CanvasTexture; bump: THREE.CanvasTexture } {
  const W = 256;
  const H = 512;
  const colorC = makeCanvas(W, H);
  const bumpC = makeCanvas(W, H);
  const cctx = colorC.getContext('2d')!;
  const bctx = bumpC.getContext('2d')!;
  const cimg = cctx.createImageData(W, H);
  const bimg = bctx.createImageData(W, H);
  for (let y = 0; y < H; y++) {
    const v = y / H;
    for (let x = 0; x < W; x++) {
      const u = x / W;
      const broad = pFbm(u, v, 8, 2, 4, 11);
      const plate = pFbm(u, v, 12, 3, 4, 29);
      const fine = pFbm(u, v, 64, 22, 2, 47);
      // 纵向裂纹：沿等值线
      const cf = pFbm(u + 0.37, v, 9, 2, 3, 61);
      const crack = Math.pow(1 - Math.min(1, Math.abs(cf - 0.5) / 0.085), 2.2);
      const cf2 = pFbm(u + 0.71, v * 1.0, 18, 4, 2, 83);
      const crack2 = Math.pow(1 - Math.min(1, Math.abs(cf2 - 0.5) / 0.07), 2) * 0.6;
      const h = clamp(0.55 * broad + 0.28 * plate + 0.12 * fine - 0.4 * crack - 0.22 * crack2, 0, 1);
      // 树皮底色（偏中性，材质与实例色再着色）
      const lo = [0.1, 0.075, 0.06];
      const mid = [0.34, 0.265, 0.2];
      const hi = [0.56, 0.47, 0.37];
      let r = h < 0.5 ? lerp(lo[0], mid[0], h * 2) : lerp(mid[0], hi[0], (h - 0.5) * 2);
      let g = h < 0.5 ? lerp(lo[1], mid[1], h * 2) : lerp(mid[1], hi[1], (h - 0.5) * 2);
      let b = h < 0.5 ? lerp(lo[2], mid[2], h * 2) : lerp(mid[2], hi[2], (h - 0.5) * 2);
      // 地衣斑块
      const lich = smoothstep(0.62, 0.74, pFbm(u, v, 5, 3, 3, 101)) * (1 - crack) * 0.5;
      r = lerp(r, 0.42, lich * 0.4);
      g = lerp(g, 0.48, lich * 0.4);
      b = lerp(b, 0.34, lich * 0.4);
      const k = (y * W + x) * 4;
      cimg.data[k] = clamp(r, 0, 1) * 255;
      cimg.data[k + 1] = clamp(g, 0, 1) * 255;
      cimg.data[k + 2] = clamp(b, 0, 1) * 255;
      cimg.data[k + 3] = 255;
      const bh = clamp(0.25 + h * 0.75, 0, 1) * 255;
      bimg.data[k] = bh;
      bimg.data[k + 1] = bh;
      bimg.data[k + 2] = bh;
      bimg.data[k + 3] = 255;
    }
  }
  cctx.putImageData(cimg, 0, 0);
  bctx.putImageData(bimg, 0, 0);
  return {
    map: canvasTex(colorC, { aniso: maxAniso }),
    bump: canvasTex(bumpC, { srgb: false, aniso: 2 }),
  };
}

// ---------------------------------------------------------------------------
// 地表材质（草地 / 腐殖土 / 岩石 / 沙石）
// ---------------------------------------------------------------------------

type TexPainter = (u: number, v: number) => [number, number, number];

function paintPixelTexture(size: number, painter: TexPainter, maxAniso: number): THREE.CanvasTexture {
  const c = makeCanvas(size, size);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [r, g, b] = painter(x / size, y / size);
      const k = (y * size + x) * 4;
      img.data[k] = clamp(r, 0, 1) * 255;
      img.data[k + 1] = clamp(g, 0, 1) * 255;
      img.data[k + 2] = clamp(b, 0, 1) * 255;
      img.data[k + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvasTex(c, { aniso: maxAniso });
}

function buildGroundTextures(maxAniso: number) {
  const grass = paintPixelTexture(256, (u, v) => {
    const n = pFbm(u, v, 6, 6, 4, 201);
    const blade = pFbm(u, v, 44, 20, 2, 207);
    const blade2 = pFbm(u + 0.3, v, 26, 50, 2, 211);
    const t = clamp(n * 0.55 + blade * 0.3 + blade2 * 0.15, 0, 1);
    const dark = [0.045, 0.12, 0.04];
    const mid = [0.15, 0.33, 0.085];
    const lite = [0.34, 0.52, 0.16];
    let r = t < 0.5 ? lerp(dark[0], mid[0], t * 2) : lerp(mid[0], lite[0], (t - 0.5) * 2);
    let g = t < 0.5 ? lerp(dark[1], mid[1], t * 2) : lerp(mid[1], lite[1], (t - 0.5) * 2);
    let b = t < 0.5 ? lerp(dark[2], mid[2], t * 2) : lerp(mid[2], lite[2], (t - 0.5) * 2);
    // 细碎草叶高光与深色缝隙，让近景地表更有颗粒感
    const hi = smoothstep(0.64, 0.8, blade) * 0.55;
    r = lerp(r, 0.4, hi);
    g = lerp(g, 0.58, hi);
    b = lerp(b, 0.18, hi);
    const gap = smoothstep(0.6, 0.78, pFbm(u + 0.37, v + 0.19, 22, 14, 2, 227)) * 0.5;
    r *= 1 - gap;
    g *= 1 - gap;
    b *= 1 - gap * 0.7;
    const dry = smoothstep(0.74, 0.85, blade2) * 0.35;
    r = lerp(r, 0.5, dry);
    g = lerp(g, 0.46, dry);
    b = lerp(b, 0.19, dry);
    return [r, g, b];
  }, maxAniso);

  const dirt = paintPixelTexture(256, (u, v) => {
    const n = pFbm(u, v, 5, 5, 4, 301);
    const grain = pFbm(u, v, 40, 40, 2, 307);
    const fibre = pFbm(u, v, 30, 8, 2, 311);
    const t = clamp(n * 0.55 + grain * 0.25 + fibre * 0.2, 0, 1);
    let r = lerp(0.16, 0.47, t);
    let g = lerp(0.105, 0.34, t);
    let b = lerp(0.065, 0.2, t);
    // 落叶碎屑
    const speck = pFbm(u, v, 36, 36, 2, 317);
    if (speck > 0.705) {
      const k = smoothstep(0.705, 0.76, speck);
      const orange = speck > 0.75;
      r = lerp(r, orange ? 0.66 : 0.4, k * 0.85);
      g = lerp(g, orange ? 0.42 : 0.26, k * 0.85);
      b = lerp(b, orange ? 0.14 : 0.1, k * 0.85);
    }
    // 深色腐殖斑
    const patch = pFbm(u + 0.5, v, 9, 9, 3, 331);
    const dark = smoothstep(0.56, 0.68, patch) * 0.35;
    r *= 1 - dark;
    g *= 1 - dark;
    b *= 1 - dark * 0.8;
    return [r, g, b];
  }, maxAniso);

  const rock = paintPixelTexture(256, (u, v) => {
    const n = pFbm(u, v, 5, 5, 5, 401);
    const strata = pFbm(u, v, 3, 14, 3, 409);
    const fine = pFbm(u, v, 30, 30, 2, 419);
    const cf = pFbm(u + 0.2, v + 0.1, 6, 6, 3, 421);
    const crack = Math.pow(1 - Math.min(1, Math.abs(cf - 0.5) / 0.055), 2);
    let t = clamp(0.45 * n + 0.3 * strata + 0.25 * fine, 0, 1);
    t *= 1 - crack * 0.55;
    let r = lerp(0.2, 0.63, t);
    let g = lerp(0.21, 0.61, t);
    let b = lerp(0.2, 0.57, t);
    const warm = (pFbm(u, v, 4, 4, 2, 431) - 0.5) * 0.14;
    r += warm;
    b -= warm;
    // 苔藓 / 地衣
    const moss = smoothstep(0.6, 0.72, pFbm(u + 0.4, v + 0.2, 5, 5, 3, 439)) * (1 - crack);
    r = lerp(r, 0.3, moss * 0.5);
    g = lerp(g, 0.42, moss * 0.5);
    b = lerp(b, 0.19, moss * 0.5);
    return [r, g, b];
  }, maxAniso);

  const sand = paintPixelTexture(256, (u, v) => {
    const n = pFbm(u, v, 6, 6, 4, 501);
    const grain = pFbm(u, v, 48, 48, 2, 509);
    const t = clamp(n * 0.45 + grain * 0.4 + 0.15, 0, 1);
    let r = lerp(0.44, 0.8, t);
    let g = lerp(0.37, 0.71, t);
    let b = lerp(0.27, 0.56, t);
    // 鹅卵石颗粒（周期性小格）
    const N = 20;
    const cx = Math.floor(u * N);
    const cy = Math.floor(v * N);
    const fx = u * N - cx;
    const fy = v * N - cy;
    const hsh = (a: number, b: number) => {
      let h = Math.imul(a + 13, 374761393) ^ Math.imul(b + 7, 668265263) ^ 0x51ed;
      h = Math.imul(h ^ (h >>> 13), 1274126177);
      h ^= h >>> 16;
      return (h >>> 0) / 4294967296;
    };
    const h1 = hsh(cx, cy);
    if (h1 > 0.42) {
      const ox = 0.25 + 0.5 * hsh(cx + 31, cy + 17);
      const oy = 0.25 + 0.5 * hsh(cx + 5, cy + 41);
      const rad = 0.14 + 0.22 * hsh(cx + 3, cy + 9);
      const d = Math.hypot(fx - ox, (fy - oy) * 1.15);
      const m = smoothstep(rad, rad * 0.68, d);
      if (m > 0) {
        const tone = hsh(cx + 71, cy + 23);
        const warm = hsh(cx + 2, cy + 61);
        const pr = lerp(0.38, 0.72, tone) + warm * 0.08;
        const pg = lerp(0.37, 0.68, tone) + warm * 0.03;
        const pb = lerp(0.35, 0.62, tone) - warm * 0.04;
        r = lerp(r, pr, m);
        g = lerp(g, pg, m);
        b = lerp(b, pb, m);
      }
    }
    return [r, g, b];
  }, maxAniso);

  return { grass, dirt, rock, sand };
}

function buildBigLeafTexture(maxAniso: number): THREE.CanvasTexture {
  const W = 256;
  const H = 512;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#2c6a2c');
  g.addColorStop(0.45, '#3f8636');
  g.addColorStop(1, '#2b6429');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  // 中脉
  const rg = ctx.createLinearGradient(0, 0, W, 0);
  rg.addColorStop(0, '#6ea34f');
  rg.addColorStop(0.5, '#b6cf7c');
  rg.addColorStop(1, '#6ea34f');
  ctx.strokeStyle = 'rgba(160,195,110,0.75)';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.moveTo(W / 2, 0);
  ctx.lineTo(W / 2, H);
  ctx.stroke();
  ctx.lineWidth = 2;
  for (let i = 0; i < 28; i++) {
    const y = (i / 28) * H;
    ctx.strokeStyle = `rgba(150,190,105,${0.25 + 0.2 * (i % 2)})`;
    ctx.beginPath();
    ctx.moveTo(W / 2, y);
    ctx.quadraticCurveTo(W * 0.72, y + 12, W - 4, y + 44);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(W / 2, y);
    ctx.quadraticCurveTo(W * 0.28, y + 12, 4, y + 44);
    ctx.stroke();
  }
  // 斑驳高光与阴影
  const rng = new RNG(4471);
  for (let i = 0; i < 40; i++) {
    ctx.fillStyle = rng.chance(0.5) ? 'rgba(255,255,170,0.05)' : 'rgba(10,40,15,0.08)';
    ctx.beginPath();
    ctx.ellipse(rng.float(20, W - 20), rng.float(10, H - 10), rng.float(10, 42), rng.float(30, 110), rng.float(-0.4, 0.4), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.fillStyle = 'rgba(90,65,25,0.25)';
  ctx.fillRect(0, 0, W, 10);
  void rg;
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

// ---------------------------------------------------------------------------
// Alpha 卡片贴图：叶簇、针叶、蕨类
// ---------------------------------------------------------------------------

function drawOvalLeaf(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  len: number,
  wid: number,
  angle: number,
  lum: number,
  warm = 0,
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const r = Math.round(clamp(lum, 0, 1) * 255);
  const g = Math.round(clamp(lum * (0.99 + warm * 0.03), 0, 1) * 255);
  const b = Math.round(clamp(lum * (0.94 - warm * 0.06), 0, 1) * 255);
  const grad = ctx.createLinearGradient(0, -len / 2, 0, len / 2);
  grad.addColorStop(0, `rgb(${r},${g},${b})`);
  grad.addColorStop(0.55, `rgb(${Math.min(255, r + 14)},${Math.min(255, g + 14)},${Math.min(255, b + 10)})`);
  grad.addColorStop(1, `rgb(${Math.max(0, r - 28)},${Math.max(0, g - 26)},${Math.max(0, b - 24)})`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(0, -len / 2);
  ctx.bezierCurveTo(wid * 0.62, -len * 0.32, wid * 0.6, len * 0.24, 0, len / 2);
  ctx.bezierCurveTo(-wid * 0.6, len * 0.24, -wid * 0.62, -len * 0.32, 0, -len / 2);
  ctx.fill();
  // 主脉与侧脉
  ctx.strokeStyle = `rgba(${Math.round(r * 0.72)},${Math.round(g * 0.76)},${Math.round(b * 0.7)},0.85)`;
  ctx.lineWidth = Math.max(1.2, len * 0.018);
  ctx.beginPath();
  ctx.moveTo(0, -len * 0.46);
  ctx.lineTo(0, len * 0.48);
  ctx.stroke();
  ctx.lineWidth = Math.max(0.8, len * 0.009);
  for (let i = 0; i < 6; i++) {
    const y = -len * 0.3 + i * len * 0.13;
    const ex = wid * 0.42 * Math.sin(((i + 0.8) / 6.8) * Math.PI);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(ex, y + len * 0.11);
    ctx.moveTo(0, y);
    ctx.lineTo(-ex, y + len * 0.11);
    ctx.stroke();
  }
  ctx.restore();
}

function drawMapleLeaf(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  rad: number,
  angle: number,
  lum: number,
  warm = 0,
) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(angle);
  const r = Math.round(lum * 255);
  const g = Math.round(lum * (0.98 + warm * 0.02) * 255);
  const b = Math.round(lum * (0.93 - warm * 0.05) * 255);
  const grad = ctx.createRadialGradient(0, 0, rad * 0.1, 0, 0, rad);
  grad.addColorStop(0, `rgb(${Math.min(255, r + 15)},${Math.min(255, g + 15)},${Math.min(255, b + 10)})`);
  grad.addColorStop(1, `rgb(${Math.max(0, r - 25)},${Math.max(0, g - 25)},${Math.max(0, b - 22)})`);
  ctx.fillStyle = grad;
  ctx.beginPath();
  const N = 110;
  for (let i = 0; i <= N; i++) {
    const a = (i / N) * Math.PI * 2;
    // 5 个主裂片 + 基部缺口
    const lobe = Math.pow(Math.abs(Math.cos(a * 2.5 + Math.PI * 0.5)), 1.7);
    let rr = rad * (0.34 + 0.66 * lobe);
    // 基部（朝下）缺口
    const baseNotch = Math.max(0, Math.cos(a - Math.PI * 1.5));
    rr *= 1 - 0.2 * baseNotch * baseNotch;
    // 边缘锯齿
    rr *= 1 + 0.045 * Math.sin(a * 42) * lobe;
    const x = Math.cos(a) * rr;
    const y = Math.sin(a) * rr * 0.94;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.fill();
  // 叶脉
  ctx.strokeStyle = `rgba(${Math.round(r * 0.68)},${Math.round(g * 0.74)},${Math.round(b * 0.65)},0.9)`;
  ctx.lineWidth = Math.max(1.2, rad * 0.035);
  for (let k = 0; k < 5; k++) {
    const a = -Math.PI / 2 + (k - 2) * (Math.PI / 4.2);
    const rr = rad * (k === 2 ? 0.95 : k === 1 || k === 3 ? 0.82 : 0.7);
    ctx.beginPath();
    ctx.moveTo(0, rad * 0.12);
    ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr * 0.94 + rad * 0.05);
    ctx.stroke();
  }
  ctx.restore();
}

function paintOakCluster(seed: number, maxAniso: number): THREE.CanvasTexture {
  const S = 512;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const rng = new RNG(seed);
  // 细枝
  ctx.strokeStyle = 'rgba(120,125,110,0.9)';
  ctx.lineCap = 'round';
  const centers = [
    [0.5, 0.5],
    [0.36, 0.37],
    [0.64, 0.38],
    [0.37, 0.64],
    [0.64, 0.63],
    [0.5, 0.24],
    [0.25, 0.52],
    [0.75, 0.52],
    [0.5, 0.76],
    [0.4, 0.5],
    [0.61, 0.55],
  ];
  for (let i = 0; i < 9; i++) {
    const a = rng.float(0, Math.PI * 2);
    ctx.lineWidth = rng.float(2, 4.5);
    ctx.beginPath();
    ctx.moveTo(S * 0.5, S * 0.5);
    ctx.quadraticCurveTo(S * 0.5 + Math.cos(a) * 70, S * 0.5 + Math.sin(a) * 70 + 20, S * 0.5 + Math.cos(a) * 135, S * 0.5 + Math.sin(a) * 135);
    ctx.stroke();
  }
  // 底层暗叶
  const leaves: { x: number; y: number; len: number; wid: number; ang: number; lum: number; warm: number }[] = [];
  for (const [cx, cy] of centers) {
    const count = 8 + Math.floor(rng.float(0, 4));
    for (let i = 0; i < count; i++) {
      const a = rng.float(0, Math.PI * 2);
      const r = rng.float(6, 40);
      const len = rng.float(74, 110);
      const wid = len * rng.float(0.46, 0.62);
      const ang = a + Math.PI / 2 + rng.float(-0.7, 0.7);
      leaves.push({ x: cx * S + Math.cos(a) * r, y: cy * S + Math.sin(a) * r, len, wid, ang, lum: rng.float(0.62, 0.98), warm: rng.float(0, 1) });
    }
  }
  leaves.sort((p, q) => p.lum - q.lum);
  for (const l of leaves) drawOvalLeaf(ctx, l.x, l.y, l.len, l.wid, l.ang, l.lum, l.warm);
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

function paintMapleCluster(seed: number, maxAniso: number): THREE.CanvasTexture {
  const S = 512;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const rng = new RNG(seed);
  ctx.strokeStyle = 'rgba(115,105,95,0.9)';
  ctx.lineCap = 'round';
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2 + rng.float(-0.3, 0.3);
    ctx.lineWidth = rng.float(2, 4);
    ctx.beginPath();
    ctx.moveTo(S * 0.5, S * 0.5);
    ctx.quadraticCurveTo(S * 0.5 + Math.cos(a + 0.3) * 70, S * 0.5 + Math.sin(a + 0.3) * 70, S * 0.5 + Math.cos(a) * 150, S * 0.5 + Math.sin(a) * 150);
    ctx.stroke();
  }
  const leaves: { x: number; y: number; rad: number; ang: number; lum: number; warm: number }[] = [];
  const centers = [
    [0.5, 0.5],
    [0.32, 0.4],
    [0.68, 0.4],
    [0.37, 0.67],
    [0.65, 0.66],
    [0.5, 0.23],
    [0.24, 0.57],
    [0.77, 0.56],
    [0.5, 0.77],
    [0.4, 0.5],
    [0.61, 0.53],
  ];
  for (const [cx, cy] of centers) {
    const count = 5 + Math.floor(rng.float(0, 3));
    for (let i = 0; i < count; i++) {
      const a = rng.float(0, Math.PI * 2);
      const r = rng.float(0, 32);
      leaves.push({
        x: cx * S + Math.cos(a) * r,
        y: cy * S + Math.sin(a) * r,
        rad: rng.float(56, 84),
        ang: rng.float(0, Math.PI * 2),
        lum: rng.float(0.66, 1.0),
        warm: rng.float(0, 1),
      });
    }
  }
  leaves.sort((p, q) => p.lum - q.lum);
  for (const l of leaves) drawMapleLeaf(ctx, l.x, l.y, l.rad, l.ang, l.lum, l.warm);
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

function paintBroadLeafCluster(seed: number, maxAniso: number): THREE.CanvasTexture {
  const S = 512;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const rng = new RNG(seed);
  ctx.strokeStyle = 'rgba(110,120,95,0.9)';
  ctx.lineCap = 'round';
  const anchors = [
    [0.5, 0.26],
    [0.3, 0.42],
    [0.7, 0.42],
    [0.36, 0.66],
    [0.64, 0.66],
    [0.5, 0.5],
  ];
  // 主枝从顶部垂下
  ctx.lineWidth = 5;
  for (const [ax, ay] of anchors) {
    ctx.beginPath();
    ctx.moveTo(ax * S + rng.float(-20, 20), S * 0.04);
    ctx.quadraticCurveTo(ax * S + rng.float(-30, 30), S * 0.2, ax * S, ay * S);
    ctx.stroke();
  }
  const leaves: { x: number; y: number; len: number; wid: number; ang: number; lum: number; warm: number }[] = [];
  for (const [ax, ay] of anchors) {
    const n = 3 + Math.floor(rng.float(0, 2));
    for (let i = 0; i < n; i++) {
      const baseX = ax * S + rng.float(-16, 16);
      const baseY = ay * S + rng.float(-20, 24);
      // 大叶片朝外下方垂落
      let ang = Math.PI / 2 + rng.float(-0.95, 0.95);
      if (rng.chance(0.3)) ang = rng.float(0, Math.PI * 2);
      const len = rng.float(125, 185);
      const wid = len * rng.float(0.38, 0.5);
      const along = len * 0.42;
      leaves.push({
        x: baseX + Math.sin(ang) * along,
        y: baseY + Math.cos(ang) * along * 0.95,
        len,
        wid,
        ang: ang + Math.PI,
        lum: rng.float(0.64, 1.0),
        warm: rng.float(0, 1),
      });
    }
  }
  leaves.sort((p, q) => p.lum - q.lum);
  for (const l of leaves) drawOvalLeaf(ctx, l.x, l.y, l.len, l.wid, l.ang, l.lum, l.warm);
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

function drawNeedleTuft(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  dir: number,
  count: number,
  len: number,
  spread: number,
  lum: number,
  width: number,
) {
  for (let i = 0; i < count; i++) {
    const a = dir + ((i + 0.5) / count - 0.5) * 2 * spread + (Math.random() - 0.5) * 0;
    const l = len * (0.72 + 0.28 * Math.abs(Math.cos(((i + 0.5) / count - 0.5) * Math.PI)));
    const v = Math.round(clamp(lum + (i % 3) * 0.05 - 0.05, 0, 1) * 255);
    ctx.strokeStyle = `rgba(${v},${Math.min(255, v + 4)},${Math.max(0, v - 12)},0.96)`;
    ctx.lineWidth = width;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }
}

function paintConiferSpray(kind: 'pine' | 'fir', seed: number, maxAniso: number): THREE.CanvasTexture {
  const S = 512;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const rng = new RNG(seed);
  ctx.lineCap = 'round';
  const twig = (x: number, y: number, ang: number, len: number, depth: number) => {
    const steps = 12;
    let px = x;
    let py = y;
    const pts: [number, number][] = [[px, py]];
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const a = ang + Math.sin(t * 3.1 + depth) * 0.12 + (kind === 'fir' ? t * 0.28 : 0);
      px += (Math.cos(a) * len) / steps;
      py += (Math.sin(a) * len) / steps;
      pts.push([px, py]);
    }
    // 枝干
    ctx.strokeStyle = 'rgba(105,100,88,0.95)';
    ctx.lineWidth = Math.max(2, (kind === 'pine' ? 7 : 5) * (1 - 0.18 * (2 - depth)));
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const p of pts) ctx.lineTo(p[0], p[1]);
    ctx.stroke();
    if (kind === 'pine') {
      // 松针簇
      for (let i = 2; i <= steps; i++) {
        const [qx, qy] = pts[i];
        const t = i / steps;
        const baseAng = ang + Math.sin(t * 3.1 + depth) * 0.12;
        drawNeedleTuft(ctx, qx, qy, baseAng + (i % 2 ? 1 : -1) * rng.float(0.35, 0.8), 7, len * 0.3 * rng.float(0.75, 1.1), 0.55, rng.float(0.78, 1.0), 2.3);
        if (i % 2 === 0) drawNeedleTuft(ctx, qx, qy, baseAng - (i % 4 ? 0.25 : -0.25), 6, len * 0.24, 0.5, rng.float(0.76, 0.97), 2.1);
      }
      drawNeedleTuft(ctx, px, py, ang, 9, len * 0.3, 0.8, 0.95, 2.3);
    } else {
      // 杉树扁平羽状针叶
      for (let i = 1; i <= steps; i++) {
        const [qx, qy] = pts[i];
        const t = i / steps;
        const baseAng = ang + Math.sin(t * 3.1 + depth) * 0.12 + t * 0.28;
        const nl = len * 0.24 * (1 - t * 0.45);
        for (const side of [-1, 1]) {
          for (let k = 0; k < 3; k++) {
            const a2 = baseAng + side * (0.9 + k * 0.18);
            const v = Math.round(rng.float(0.72, 1.0) * 255);
            ctx.strokeStyle = `rgba(${v},${Math.min(255, v + 5)},${v - 10},0.95)`;
            ctx.lineWidth = 3.2;
            ctx.beginPath();
            ctx.moveTo(qx, qy);
            ctx.lineTo(qx + Math.cos(a2) * nl * (1 - k * 0.18), qy + Math.sin(a2) * nl * (1 - k * 0.18));
            ctx.stroke();
          }
        }
        // 向前的短针
        const v = Math.round(rng.float(0.76, 1.0) * 255);
        ctx.strokeStyle = `rgba(${v},${v},${v - 8},0.95)`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(qx, qy);
        ctx.lineTo(qx + Math.cos(baseAng) * nl * 0.8, qy + Math.sin(baseAng) * nl * 0.8);
        ctx.stroke();
      }
    }
    if (depth > 0) {
      const t = kind === 'pine' ? 0.42 : 0.3;
      const [sx, sy] = pts[Math.floor(steps * t)];
      const [sx2, sy2] = pts[Math.floor(steps * 0.68)];
      twig(sx, sy, ang - 0.52 + (kind === 'fir' ? 0.15 : 0), len * (kind === 'pine' ? 0.56 : 0.62), depth - 1);
      twig(sx2, sy2, ang + (kind === 'fir' ? -0.28 : 0.5), len * (kind === 'pine' ? 0.48 : 0.55), depth - 1);
    }
  };
  if (kind === 'pine') {
    twig(34, S * 0.52, -0.14, 380, 2);
    twig(36, S * 0.5, -0.52, 310, 1);
    twig(36, S * 0.52, 0.34, 300, 1);
  } else {
    twig(30, S * 0.36, 0.22, 390, 2);
    twig(30, S * 0.62, -0.1, 350, 1);
  }
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

function paintFernFrond(seed: number, maxAniso: number): THREE.CanvasTexture {
  const W = 256;
  const H = 512;
  const c = makeCanvas(W, H);
  const ctx = c.getContext('2d')!;
  const rng = new RNG(seed);
  const cx = W / 2;
  // 叶轴
  ctx.strokeStyle = 'rgba(160,175,130,0.98)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(cx, H - 6);
  ctx.quadraticCurveTo(cx + 8, H * 0.5, cx - 4, 12);
  ctx.stroke();
  const pairs = 22;
  for (let i = 0; i < pairs; i++) {
    const t = i / (pairs - 1);
    const y = lerp(H - 44, 30, t);
    const env = Math.pow(Math.sin(Math.PI * clamp(0.1 + t * 0.9, 0, 1)), 0.62) * (1 - 0.45 * t);
    const len = 108 * env + 6;
    for (const side of [-1, 1]) {
      const ang = side * (0.24 + 0.15 * (1 - t)) + rng.float(-0.03, 0.03);
      const lum = rng.float(0.78, 1.0);
      // 小羽片
      for (let k = 0; k < 7; k++) {
        const kt = (k + 0.5) / 7;
        const bx = cx + side * Math.sin(Math.abs(ang)) * len * kt * 0.94;
        const by = y - Math.cos(ang) * len * kt * 0.35 + Math.sin(ang) * len * kt * 0.16;
        const pl = (1 - kt * 0.55) * 23 * (0.65 + env * 0.55);
        const v = Math.round(lum * 255);
        ctx.fillStyle = `rgba(${v},${v},${Math.round(v * 0.92)},0.97)`;
        ctx.beginPath();
        ctx.ellipse(bx, by, pl * 0.88, pl * 0.34, side * -0.32, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

function paintCreeperLeaves(seed: number, maxAniso: number): THREE.CanvasTexture {
  const S = 512;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const rng = new RNG(seed);
  ctx.strokeStyle = 'rgba(110,125,90,0.9)';
  ctx.lineCap = 'round';
  // 垂挂藤蔓
  const strands = [0.22, 0.42, 0.58, 0.78];
  const leaves: { x: number; y: number; len: number; wid: number; ang: number; lum: number; warm: number }[] = [];
  for (const sx of strands) {
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(sx * S, 0);
    for (let i = 1; i <= 10; i++) {
      const y = (i / 10) * S * 0.94;
      ctx.lineTo(sx * S + Math.sin(i * 1.3 + sx * 9) * 28, y);
    }
    ctx.stroke();
    for (let i = 0; i < 13; i++) {
      const t = (i + 0.5) / 13;
      const y = t * S * 0.9 + 20;
      const x = sx * S + Math.sin(t * 13 + sx * 9) * 28;
      const side = i % 2 ? 1 : -1;
      const len = rng.float(56, 86) * (1 - 0.25 * t);
      const ang = side * rng.float(0.6, 1.25) + (rng.chance(0.3) ? Math.PI : 0);
      leaves.push({
        x: x + side * len * 0.28,
        y: y + len * 0.18,
        len,
        wid: len * 0.62,
        ang: ang + Math.PI / 2,
        lum: rng.float(0.68, 1.0),
        warm: rng.float(0, 1),
      });
    }
  }
  leaves.sort((p, q) => p.lum - q.lum);
  for (const l of leaves) drawOvalLeaf(ctx, l.x, l.y, l.len, l.wid, l.ang, l.lum, l.warm);
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

function paintSingleLeaf(maxAniso: number): THREE.CanvasTexture {
  const c = makeCanvas(128, 128);
  const ctx = c.getContext('2d')!;
  drawOvalLeaf(ctx, 64, 64, 112, 54, 0.5, 0.93, 0.4);
  return canvasTex(c, { aniso: 2, wrap: false });
}

function paintMist(maxAniso: number): THREE.CanvasTexture {
  const S = 256;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(S, S);
  for (let y = 0; y < S; y++) {
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const v = y / S;
      const dx = u - 0.5;
      const dy = v - 0.5;
      const d = Math.sqrt(dx * dx + dy * dy) * 2;
      const fall = Math.pow(clamp(1 - d, 0, 1), 1.6);
      const n = pFbm(u, v, 4, 4, 4, 701);
      const n2 = pFbm(u + 0.27, v + 0.41, 7, 7, 3, 709);
      const a = fall * smoothstep(0.25, 0.8, n * 0.65 + n2 * 0.35 + fall * 0.35);
      const k = (y * S + x) * 4;
      img.data[k] = 255;
      img.data[k + 1] = 255;
      img.data[k + 2] = 255;
      img.data[k + 3] = clamp(a * 1.25, 0, 1) * 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

function paintGlow(): THREE.CanvasTexture {
  const S = 64;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.65)');
  g.addColorStop(0.6, 'rgba(255,255,255,0.16)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function paintFlowerCard(maxAniso: number): THREE.CanvasTexture {
  // 用于远处/灌木上的小野花卡片（多种颜色由顶点色/实例色决定，贴图仅白色花瓣）
  const S = 256;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const rng = new RNG(905);
  const flower = (x: number, y: number, r: number, petals: number) => {
    ctx.fillStyle = 'rgba(245,245,235,0.98)';
    for (let i = 0; i < petals; i++) {
      const a = (i / petals) * Math.PI * 2 + rng.float(-0.1, 0.1);
      ctx.beginPath();
      ctx.ellipse(x + Math.cos(a) * r * 0.58, y + Math.sin(a) * r * 0.58, r * 0.52, r * 0.26, a, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(210,170,80,1)';
    ctx.beginPath();
    ctx.arc(x, y, r * 0.22, 0, Math.PI * 2);
    ctx.fill();
  };
  ctx.strokeStyle = 'rgba(120,160,90,0.95)';
  ctx.lineWidth = 4;
  const pts: [number, number][] = [
    [128, 250, 0],
    [70, 210, 0],
    [190, 215, 0],
    [100, 150, 0],
    [170, 140, 0],
    [55, 130, 0],
    [205, 100, 0],
    [128, 90, 0],
    [85, 60, 0],
    [180, 50, 0],
  ].map((p) => [p[0], p[1]]);
  for (let i = 1; i < pts.length; i += 4) {
    const seg = pts.slice(i, i + 4);
    if (seg.length > 0) {
      ctx.beginPath();
      ctx.moveTo(128, 250);
      for (const p of seg) ctx.lineTo(p[0], p[1]);
      ctx.stroke();
    }
  }
  const flowers: [number, number, number, number][] = [
    [70, 205, 22, 6],
    [190, 210, 20, 5],
    [100, 145, 18, 6],
    [170, 135, 24, 6],
    [55, 125, 17, 5],
    [205, 95, 20, 6],
    [128, 85, 24, 6],
    [85, 55, 17, 5],
    [180, 45, 21, 6],
    [140, 170, 15, 5],
  ];
  for (const [x, y, r, p] of flowers) flower(x, y, r, p);
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

function paintGrassCard(seed: number, maxAniso: number): THREE.CanvasTexture {
  const S = 256;
  const c = makeCanvas(S, S);
  const ctx = c.getContext('2d')!;
  const rng = new RNG(seed);
  const palette: [number, number, number][] = [
    [26, 52, 22],
    [38, 72, 28],
    [52, 94, 36],
    [72, 116, 44],
    [94, 136, 54],
    [122, 130, 62],
  ];
  const blade = (x0: number, height: number, lean: number, width: number, col: [number, number, number], alpha: number) => {
    const y0 = S;
    const y1 = S - height;
    const tipX = x0 + lean;
    const midX = x0 + lean * 0.35 + rng.float(-10, 10);
    const midY = S - height * 0.55;
    const g = ctx.createLinearGradient(0, y0, 0, y1);
    const dk = 0.55;
    g.addColorStop(0, `rgba(${Math.round(col[0] * dk)},${Math.round(col[1] * dk)},${Math.round(col[2] * dk)},${alpha})`);
    g.addColorStop(0.6, `rgba(${col[0]},${col[1]},${col[2]},${alpha})`);
    g.addColorStop(1, `rgba(${Math.min(255, col[0] + 20)},${Math.min(255, col[1] + 18)},${Math.min(255, col[2] + 10)},${alpha})`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x0 - width, y0);
    ctx.quadraticCurveTo(midX - width * 0.55, midY, tipX, y1);
    ctx.quadraticCurveTo(midX + width * 0.55, midY, x0 + width, y0);
    ctx.closePath();
    ctx.fill();
  };
  // 后排深色草叶
  for (let i = 0; i < 40; i++) {
    const x0 = 128 + rng.float(-80, 80);
    blade(x0, rng.float(86, 164), rng.float(-62, 62), rng.float(2.2, 3.6), palette[rng.int(0, 2)], 0.96);
  }
  // 前排亮色草叶
  for (let i = 0; i < 52; i++) {
    const x0 = 128 + rng.float(-100, 100);
    blade(x0, rng.float(68, 188), rng.float(-84, 84), rng.float(1.7, 3.3), rng.chance(0.14) ? palette[5] : palette[rng.int(1, 4)], 0.98);
  }
  return canvasTex(c, { aniso: maxAniso, wrap: false });
}

/**
 * 将带透明通道的 Canvas 贴图转换为 DataTexture，并把完全透明像素的 RGB
 * 填充为叶片平均色（alpha bleed）。这样 mipmap 平均后远处树冠仍然保持叶色，
 * 不会被透明区域的白色或黑色“污染”成苍白鬼影。
 */
function alphaBleedTexture(canvas: HTMLCanvasElement, maxAniso: number): THREE.DataTexture {
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.getImageData(0, 0, w, h);
  const d = img.data;
  let sr = 0;
  let sg = 0;
  let sb = 0;
  let sw = 0;
  for (let i = 0; i < d.length; i += 4) {
    const a = d[i + 3];
    if (a > 120) {
      const wgt = a / 255;
      sr += d[i] * wgt;
      sg += d[i + 1] * wgt;
      sb += d[i + 2] * wgt;
      sw += wgt;
    }
  }
  if (sw > 0) {
    sr /= sw;
    sg /= sw;
    sb /= sw;
  } else {
    sr = sg = sb = 140;
  }
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 8) {
      d[i] = sr;
      d[i + 1] = sg;
      d[i + 2] = sb;
      d[i + 3] = 0;
    }
  }
  const tex = new THREE.DataTexture(d, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = true;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = maxAniso;
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// 贴图集合
// ---------------------------------------------------------------------------

export interface TextureSet {
  barkMap: THREE.CanvasTexture;
  barkBump: THREE.CanvasTexture;
  groundGrass: THREE.CanvasTexture;
  groundDirt: THREE.CanvasTexture;
  groundRock: THREE.CanvasTexture;
  groundSand: THREE.CanvasTexture;
  oakCluster: THREE.Texture;
  mapleCluster: THREE.Texture;
  broadLeafCluster: THREE.Texture;
  pineSpray: THREE.Texture;
  firSpray: THREE.Texture;
  fernFrond: THREE.Texture;
  creeperLeaves: THREE.Texture;
  singleLeaf: THREE.Texture;
  bigLeaf: THREE.Texture;
  mist: THREE.Texture;
  glow: THREE.Texture;
  flowerCard: THREE.Texture;
  grassCard: THREE.Texture;
}

export function createTextures(maxAniso: number): TextureSet {
  const bark = buildBark(maxAniso);
  const ground = buildGroundTextures(maxAniso);
  return {
    barkMap: bark.map,
    barkBump: bark.bump,
    groundGrass: ground.grass,
    groundDirt: ground.dirt,
    groundRock: ground.rock,
    groundSand: ground.sand,
    oakCluster: alphaBleedTexture(paintOakCluster(1101, maxAniso).image as HTMLCanvasElement, maxAniso),
    mapleCluster: alphaBleedTexture(paintMapleCluster(1207, maxAniso).image as HTMLCanvasElement, maxAniso),
    broadLeafCluster: alphaBleedTexture(paintBroadLeafCluster(1309, maxAniso).image as HTMLCanvasElement, maxAniso),
    pineSpray: alphaBleedTexture(paintConiferSpray('pine', 1409, maxAniso).image as HTMLCanvasElement, maxAniso),
    firSpray: alphaBleedTexture(paintConiferSpray('fir', 1511, maxAniso).image as HTMLCanvasElement, maxAniso),
    fernFrond: alphaBleedTexture(paintFernFrond(1601, maxAniso).image as HTMLCanvasElement, maxAniso),
    creeperLeaves: alphaBleedTexture(paintCreeperLeaves(1709, maxAniso).image as HTMLCanvasElement, maxAniso),
    singleLeaf: alphaBleedTexture(paintSingleLeaf(maxAniso).image as HTMLCanvasElement, maxAniso),
    bigLeaf: buildBigLeafTexture(maxAniso),
    mist: paintMist(maxAniso),
    glow: paintGlow(),
    flowerCard: alphaBleedTexture(paintFlowerCard(maxAniso).image as HTMLCanvasElement, maxAniso),
    grassCard: alphaBleedTexture(paintGrassCard(731, maxAniso).image as HTMLCanvasElement, maxAniso),
  };
}
