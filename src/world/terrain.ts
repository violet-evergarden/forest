import * as THREE from 'three';
import { clamp, hash2, lerp, valueNoise } from '../core/noise';
import { WORLD, biomeWeights } from './config';
import { terrainSurfaceAt } from './heightfield';
import type { TextureSet } from '../vegetation/textures';
import { envUniforms } from './envUniforms';

export interface TerrainHandle {
  mesh: THREE.Mesh;
  material: THREE.MeshLambertMaterial;
  uniforms: {
    uTime: { value: number };
    uDapple: { value: number };
    uDappleTint: { value: THREE.Color };
  };
  shaderUniforms: Record<string, { value: unknown }> | null;
}

function linearToSRGB(v: number): number {
  const c = clamp(v, 0, 1);
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

/** 中性细节贴图：线性均值约为 1.0 的草叶 / 泥土颗粒，编码为 sRGB 字节 */
function buildDetailTexture(size = 256): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const tile = (fx: number, fy: number, seed: number) => {
        const ix = u * fx;
        const iy = v * fy;
        const x0 = Math.floor(ix) % fx;
        const x1 = (x0 + 1) % fx;
        const y0 = Math.floor(iy) % fy;
        const y1 = (y0 + 1) % fy;
        const fx0 = ix - Math.floor(ix);
        const fy0 = iy - Math.floor(iy);
        const sx = fx0 * fx0 * (3 - 2 * fx0);
        const sy = fy0 * fy0 * (3 - 2 * fy0);
        const a = hash2(x0, y0, seed);
        const b = hash2(x1, y0, seed);
        const c = hash2(x0, y1, seed);
        const d = hash2(x1, y1, seed);
        return lerp(lerp(a, b, sx), lerp(c, d, sx), sy);
      };
      const broad = tile(8, 8, 11) * 0.45 + tile(16, 16, 23) * 0.3 + tile(32, 24, 41) * 0.25;
      const blade = tile(48, 22, 67) * 0.55 + tile(26, 52, 71) * 0.45;
      const speck = Math.pow(clamp(tile(22, 38, 53), 0, 1), 2.2);
      const fine = valueNoise(x * 0.55, y * 0.55, 97) * 0.5 + tile(64, 64, 101) * 0.5;
      // 线性亮度围绕 1.0 波动
      let l = 1.08 + (broad - 0.5) * 0.42 + (blade - 0.5) * 0.6 + (fine - 0.5) * 0.36 + (speck - 0.2) * 0.65;
      l = clamp(l, 0.62, 1.85);
      const r = l * (1.0 + (speck - 0.2) * 0.16);
      const g = l * 0.99;
      const b = l * (0.9 + (broad - 0.5) * 0.12);
      const k = (y * size + x) * 4;
      data[k] = Math.round(linearToSRGB(r * 0.9) * 255);
      data[k + 1] = Math.round(linearToSRGB(g * 0.9) * 255);
      data[k + 2] = Math.round(linearToSRGB(b * 0.9) * 255);
      data[k + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** 各生态区域的草地基色（线性空间） */
const GRASS_LINEAR: Record<string, [number, number, number]> = {
  meadow: [0.05, 0.12, 0.026],
  deep: [0.026, 0.07, 0.028],
  jungle: [0.024, 0.082, 0.026],
  ancient: [0.064, 0.088, 0.03],
  valley: [0.07, 0.09, 0.036],
  falls: [0.038, 0.092, 0.03],
};
const DIRT_LINEAR: [number, number, number] = [0.115, 0.076, 0.046];
const ROCK_LINEAR: [number, number, number] = [0.165, 0.165, 0.156];
const SAND_LINEAR: [number, number, number] = [0.36, 0.285, 0.18];

/**
 * 优化后的地表：
 *   - 启动时把四层混合（草 / 腐殖土 / 岩石 / 沙石 + 生态色调 + 湿度）烘焙成一张 217² 宏观色图；
 *   - 运行时使用 MeshLambertMaterial（代替完整 PBR Standard），仅额外采样 1 张平铺细节贴图几次，
 *     在保持草地层次、泥土过渡与阴影接收的同时，把地形片元成本降低约 3~4 倍。
 */
export function createTerrain(_tex: TextureSet): TerrainHandle {
  const seg = WORLD.terrainSegments;
  const n = seg + 1;
  const count = n * n;
  const positions = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const indices = new Uint32Array(seg * seg * 6);
  const macro = new Uint8Array(count * 4);

  const step = WORLD.size / seg;
  for (let iz = 0; iz < n; iz++) {
    const z = -WORLD.half + iz * step;
    for (let ix = 0; ix < n; ix++) {
      const x = -WORLD.half + ix * step;
      const i = iz * n + ix;
      const s = terrainSurfaceAt(x, z);
      positions[i * 3] = x;
      positions[i * 3 + 1] = s.h;
      positions[i * 3 + 2] = z;
      uvs[i * 2] = (ix + 0.5) / n;
      uvs[i * 2 + 1] = (iz + 0.5) / n;

      const w = biomeWeights(x, z);
      let gr = 0, gg = 0, gb = 0;
      let sw = 0;
      (Object.keys(GRASS_LINEAR) as (keyof typeof GRASS_LINEAR)[]).forEach((k) => {
        const bw = w[k as keyof typeof w] ?? 0;
        const gc = GRASS_LINEAR[k];
        gr += gc[0] * bw;
        gg += gc[1] * bw;
        gb += gc[2] * bw;
        sw += bw;
      });
      sw = sw || 1;
      gr /= sw;
      gg /= sw;
      gb /= sw;

      // 宏观斑驳（大尺度明暗、草甸干斑、林下深浅）
      const nA = valueNoise(x * 0.028 + 13.1, z * 0.028 - 7.7, 201);
      const nB = valueNoise(x * 0.085 - 3.3, z * 0.085 + 5.1, 211);
      const nC = valueNoise(x * 0.013 + 1.7, z * 0.013 + 9.2, 223);
      const macroVar = 0.8 + nA * 0.36 + (nB - 0.5) * 0.16 + w.meadow * (Math.max(0, nC - 0.55) * 0.35);
      gr *= macroVar * (0.94 + w.meadow * 0.14 + (nC - 0.5) * 0.12);
      gg *= macroVar * (1.0 - w.valley * 0.06);
      gb *= macroVar * (0.86 + w.jungle * 0.06 - w.valley * 0.04);

      const dirtVar = 0.76 + nB * 0.5 + (nA - 0.5) * 0.2;
      const dr = DIRT_LINEAR[0] * dirtVar;
      const dg = DIRT_LINEAR[1] * dirtVar;
      const db = DIRT_LINEAR[2] * dirtVar;
      const rockVar = 0.76 + nA * 0.42 + (nB - 0.5) * 0.25;
      const rr = ROCK_LINEAR[0] * rockVar;
      const rg = ROCK_LINEAR[1] * rockVar;
      const rb = ROCK_LINEAR[2] * rockVar;
      const sandVar = 0.84 + nB * 0.34;
      const sr = SAND_LINEAR[0] * sandVar;
      const sg = SAND_LINEAR[1] * sandVar;
      const sb = SAND_LINEAR[2] * sandVar;

      const wetK = 1 - clamp(s.wet, 0, 1) * 0.5;
      const tintK = 0.86 + (s.tint[0] + s.tint[1] + s.tint[2]) * 0.05;
      let r = (gr * s.grass + dr * s.dirt + rr * s.rock + sr * s.sand) * wetK * tintK;
      let g = (gg * s.grass + dg * s.dirt + rg * s.rock + sg * s.sand) * wetK * tintK;
      let b = (gb * s.grass + db * s.dirt + rb * s.rock + sb * s.sand) * wetK * tintK;
      if (s.wet > 0.95) {
        r *= 0.86;
        b *= 1.06;
      }
      macro[i * 4] = Math.round(linearToSRGB(r) * 255);
      macro[i * 4 + 1] = Math.round(linearToSRGB(g) * 255);
      macro[i * 4 + 2] = Math.round(linearToSRGB(b) * 255);
      // alpha 通道存储细节强度（草地 / 腐殖土强，裸岩 / 沙地弱）
      macro[i * 4 + 3] = Math.round(clamp(s.grass * 1.0 + s.dirt * 0.8 + 0.08, 0, 1) * 255);
    }
  }
  let ptr = 0;
  for (let iz = 0; iz < seg; iz++) {
    for (let ix = 0; ix < seg; ix++) {
      const a = iz * n + ix;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  geo.computeBoundingBox();

  const macroTex = new THREE.DataTexture(macro, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
  macroTex.colorSpace = THREE.SRGBColorSpace;
  macroTex.wrapS = THREE.ClampToEdgeWrapping;
  macroTex.wrapT = THREE.ClampToEdgeWrapping;
  macroTex.magFilter = THREE.LinearFilter;
  macroTex.minFilter = THREE.LinearFilter;
  macroTex.generateMipmaps = false;
  macroTex.flipY = false;
  macroTex.needsUpdate = true;

  const detailTex = buildDetailTexture(256);

  const uniforms = {
    uTime: { value: 0 },
    uDapple: { value: 1.0 },
    uDappleTint: { value: new THREE.Color(0xffe2a8) },
  };

  const material = new THREE.MeshLambertMaterial({
    map: macroTex,
    color: 0xffffff,
  });
  let shaderRef: { uniforms: Record<string, { value: unknown }> } | null = null;
  material.customProgramCacheKey = () => 'terrain-baked-lambert-v4';
  material.onBeforeCompile = (shader) => {
    shaderRef = shader as unknown as { uniforms: Record<string, { value: unknown }> };
    shader.uniforms.tDetail = { value: detailTex };
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uDapple = uniforms.uDapple;
    shader.uniforms.uDappleTint = uniforms.uDappleTint;
    // 统一环境湿度：雨天 / 雨后地面略微变深并偏冷绿（不改烘焙色图）
    shader.uniforms.uWetness = envUniforms.uWetness;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        varying vec2 vDetailUv;
        varying vec3 vTWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        /* glsl */ `#include <begin_vertex>
        vDetailUv = position.xz * 0.36;
        vTWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        uniform sampler2D tDetail;
        uniform float uTime;
        uniform float uDapple;
        uniform float uWetness;
        varying vec2 vDetailUv;
        varying vec3 vTWorldPos;`,
      )
      .replace(
        '#include <map_fragment>',
        /* glsl */ `
        {
          vec4 macro = texture2D(map, vMapUv);
          // 性能：两尺度细节采样（大尺度草叶 + 中尺度颗粒），减少一次全屏纹理采样
          float dA = texture2D(tDetail, vDetailUv).g;
          float dB = texture2D(tDetail, vDetailUv * 3.17 + vec2(0.37, 0.61)).g;
          float grassDetail = 0.5 + (dA * 0.62 + dB * 0.5) * 0.86;
          float rockDetail = 0.8 + (dB - 0.86) * 0.46;
          vec3 detail = vec3(mix(rockDetail, grassDetail, macro.a));
          diffuseColor.rgb *= macro.rgb * detail;
          // 雨天湿润：地面颜色略微变深、偏饱和偏冷（草地更明显，沙石次之）
          float wetMask = 0.55 + 0.45 * macro.a;
          diffuseColor.rgb *= 1.0 - 0.3 * uWetness * wetMask;
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.84, 0.96, 0.98), uWetness * 0.8);
        }`,
      )
      .replace(
        '#include <lights_fragment_end>',
        /* glsl */ `#include <lights_fragment_end>
        {
          // 动态树影光斑：随风缓慢漂移的直射光调制（纯解析交叉波，省去一次全屏纹理采样）
          float dn = 0.5 + 0.5 * sin(vTWorldPos.x * 0.21 + uTime * 0.29 + sin(vTWorldPos.z * 0.09) * 1.7);
          float dn2 = 0.5 + 0.5 * sin(vTWorldPos.z * 0.17 - uTime * 0.23 + sin(vTWorldPos.x * 0.07 + 1.3) * 1.4);
          float dapple = smoothstep(0.76, 1.14, (dn * 0.58 + dn2 * 0.46) * 0.92);
          reflectedLight.directDiffuse *= mix(1.0, mix(0.74, 1.16, dapple), uDapple);
        }`,
      );
  };

  const mesh = new THREE.Mesh(geo, material);
  mesh.receiveShadow = true;
  mesh.castShadow = false;
  mesh.name = 'terrain';
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();

  return {
    mesh,
    material,
    uniforms,
    get shaderUniforms() {
      return shaderRef ? shaderRef.uniforms : null;
    },
  };
}
