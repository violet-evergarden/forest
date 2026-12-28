import * as THREE from 'three';

/**
 * 水体专用噪声贴图（256×256 可平铺 DataTexture）：
 *   R,G = 切空间法线 xy（-1..1 映射到 0..1），由三倍频周期值噪声的高度场求导得到
 *   B   = 泡沫噪声（高频周期 fbm，0..1）
 *   A   = 焦散 / 细碎噪声（另一组周期的脊状噪声）
 *
 * 水体与瀑布着色器都改为采样这张贴图而不是在片元里实时计算多层值噪声，
 * 在弱核显（Intel Iris Plus 等）上能显著降低 ALU 压力。
 */
function ihash(x: number, y: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  h = h ^ (h >>> 16);
  return (h >>> 0) / 4294967295;
}

function vnoise(x: number, y: number, period: number, seed: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const uy = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const x0 = ((ix % period) + period) % period;
  const y0 = ((iy % period) + period) % period;
  const x1 = (x0 + 1) % period;
  const y1 = (y0 + 1) % period;
  const a = ihash(x0, y0, seed);
  const b = ihash(x1, y0, seed);
  const c = ihash(x0, y1, seed);
  const d = ihash(x1, y1, seed);
  return (a + (b - a) * ux) * (1 - uy) + (c + (d - c) * ux) * uy;
}

/** 周期 fbm：u,v ∈ [0,1)，basePeriod 为第一倍频的晶格数 */
function pfbm(u: number, v: number, basePeriod: number, octaves: number, seed: number, gain = 0.5): number {
  let sum = 0;
  let amp = 1;
  let norm = 0;
  let p = basePeriod;
  for (let o = 0; o < octaves; o++) {
    sum += amp * vnoise(u * p, v * p, p, seed + o * 17);
    norm += amp;
    amp *= gain;
    p *= 2;
  }
  return sum / norm;
}

export function createWaterNoiseTexture(): THREE.DataTexture {
  const S = 256;
  const data = new Uint8Array(S * S * 4);

  // 1) 高度场（周期 4 / 8 / 16 / 32 晶格）
  const height = new Float32Array(S * S);
  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      height[y * S + x] =
        pfbm(u, v, 4, 4, 101, 0.52) * 0.62 +
        pfbm(u + 0.37, v + 0.21, 7, 2, 211, 0.5) * 0.38;
    }
  }

  // 2) 法线（有限差分，按高度标准差归一化）
  let mean = 0;
  for (let i = 0; i < height.length; i++) mean += height[i];
  mean /= height.length;
  let variance = 0;
  for (let i = 0; i < height.length; i++) {
    const d = height[i] - mean;
    variance += d * d;
  }
  const std = Math.sqrt(variance / height.length) || 1;
  const slopeK = 0.42 / std; // 让典型坡度约 0.42

  for (let y = 0; y < S; y++) {
    const ym = ((y - 1 + S) % S) * S;
    const yp = ((y + 1) % S) * S;
    const y0 = y * S;
    for (let x = 0; x < S; x++) {
      const xm = (x - 1 + S) % S;
      const xp = (x + 1) % S;
      const dx = (height[y0 + xp] - height[y0 + xm]) * 0.5 * slopeK;
      const dy = (height[yp + x] - height[ym + x]) * 0.5 * slopeK;
      // n = normalize(-dh/du, -dh/dv, 1)
      const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
      const nx = -dx * inv;
      const ny = -dy * inv;
      // 泡沫：高频 fbm（对比度拉伸）
      const f = pfbm(x / S, y / S, 6, 4, 307, 0.55);
      const foam = Math.min(1, Math.max(0, (f - 0.28) * 2.05));
      // 焦散：脊状噪声
      const c1 = pfbm(x / S + 0.13, y / S + 0.71, 5, 2, 401, 0.5);
      const c2 = pfbm(x / S + 0.57, y / S + 0.29, 9, 2, 503, 0.5);
      const caust = Math.min(1, Math.max(0, 1 - Math.abs(c1 - c2) * 4.2));
      const o = (y0 + x) * 4;
      data[o] = Math.round(Math.min(1, Math.max(0, nx * 0.5 + 0.5)) * 255);
      data[o + 1] = Math.round(Math.min(1, Math.max(0, ny * 0.5 + 0.5)) * 255);
      data[o + 2] = Math.round(foam * 255);
      data[o + 3] = Math.round(caust * 255);
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.name = 'water-noise';
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
