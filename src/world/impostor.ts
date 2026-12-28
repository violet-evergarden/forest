import * as THREE from 'three';
import type { PlantMaterials } from '../vegetation/materials';
import type { TreeKind, TreeVariantDef } from '../vegetation/trees';
import { coniferLightUniforms, windUniforms } from '../vegetation/materials';

export interface ImpostorCell {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  /** 单元格宽高比（宽 / 高），用于把卡片比例与图集对齐 */
  aspect: number;
}

export interface ImpostorAtlasHandle {
  texture: THREE.Texture;
  /** cells[kind][variantIdx] */
  cells: Record<TreeKind, ImpostorCell[]>;
  /** 克隆 LOD2 材质（每块共享同一 shader program，仅独立 uniform） */
  makeFadeMaterial: () => { material: THREE.ShaderMaterial; setFade: (v: number) => void };
}

interface RenderableBase {
  map: THREE.Texture | null;
  color: THREE.Color;
  alphaTest: number;
}

function extractBase(mat: THREE.Material): RenderableBase {
  const anyMat = mat as THREE.Material & {
    map?: THREE.Texture | null;
    color?: THREE.Color;
    uniforms?: Record<string, { value: unknown }>;
  };
  if (anyMat.uniforms) {
    return {
      map: (anyMat.uniforms.uMap?.value as THREE.Texture) ?? null,
      color: (anyMat.uniforms.uColor?.value as THREE.Color)?.clone() ?? new THREE.Color(0xffffff),
      alphaTest: (anyMat.uniforms.uAlphaTest?.value as number) ?? 0.36,
    };
  }
  return {
    map: anyMat.map ?? null,
    color: anyMat.color ? anyMat.color.clone() : new THREE.Color(0xffffff),
    alphaTest: anyMat.alphaTest ?? 0.36,
  };
}

const LOD2_VERT = /* glsl */ `
attribute float aWind;
uniform float uTime;
uniform float uWind;
uniform float uFade;
varying vec2 vUv;
varying vec3 vTint;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vFade;
void main() {
  vUv = uv;
  vFade = uFade;
  vTint = vec3(1.0);
  #ifdef USE_COLOR
    vTint *= color;
  #endif
  vec3 p = position;
  float w = clamp(aWind, 0.0, 1.0) * uWind;
  float ph = p.x * 0.11 + p.z * 0.09;
  p.x += sin(uTime * 1.1 + ph) * 0.22 * w;
  p.z += cos(uTime * 0.9 + ph * 1.2) * 0.16 * w;
  vWorldPos = p;
  vNormalW = normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}
`;

const LOD2_FRAG = /* glsl */ `
uniform sampler2D tAtlas;
uniform float uAlphaTest;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uHemiSky;
uniform vec3 uHemiGround;
uniform vec3 uFogColor;
uniform float uFogDensity;
uniform vec3 uCamPos;
varying vec2 vUv;
varying vec3 vTint;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying float vFade;
float bayer4(vec2 p) {
  vec2 f = floor(mod(p, 4.0));
  int idx = int(f.x) + int(f.y) * 4;
  float m = 0.0;
  if (idx == 0) m = 0.0;
  else if (idx == 1) m = 8.0;
  else if (idx == 2) m = 2.0;
  else if (idx == 3) m = 10.0;
  else if (idx == 4) m = 12.0;
  else if (idx == 5) m = 4.0;
  else if (idx == 6) m = 14.0;
  else if (idx == 7) m = 6.0;
  else if (idx == 8) m = 3.0;
  else if (idx == 9) m = 11.0;
  else if (idx == 10) m = 1.0;
  else if (idx == 11) m = 9.0;
  else if (idx == 12) m = 15.0;
  else if (idx == 13) m = 7.0;
  else if (idx == 14) m = 13.0;
  else m = 5.0;
  return (m + 0.5) / 16.0;
}
void main() {
  vec4 tex = texture2D(tAtlas, vUv);
  if (tex.a < uAlphaTest) discard;
  if (vFade < 0.999 && bayer4(gl_FragCoord.xy) > vFade) discard;
  vec3 n = normalize(vNormalW);
  float ndl = 0.32 + 0.55 * abs(dot(n, normalize(uSunDir)));
  vec3 hemi = mix(uHemiGround, uHemiSky, 0.56);
  vec3 col = tex.rgb * vTint * (hemi * 0.2 + uSunColor * (0.24 + 0.44 * ndl));
  float d = length(uCamPos - vWorldPos);
  float fogF = clamp(1.0 - exp(-uFogDensity * uFogDensity * d * d), 0.0, 1.0);
  col = mix(col, uFogColor, fogF);
  gl_FragColor = vec4(col, 1.0);
}
`;

export function buildTreeImpostorAtlas(
  renderer: THREE.WebGLRenderer,
  variants: Record<TreeKind, TreeVariantDef[]>,
  mats: PlantMaterials,
): ImpostorAtlasHandle {
  const COLS = 4;
  const ROWS = 2;
  const CW = 256;
  const CH = 384;
  const rt = new THREE.WebGLRenderTarget(COLS * CW, ROWS * CH, {
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    generateMipmaps: false,
  });

  const kinds: TreeKind[] = ['oak', 'maple', 'pine', 'fir'];
  const canopyBase: Record<TreeKind, THREE.Material> = {
    oak: mats.oakLeaf,
    maple: mats.mapleLeaf,
    pine: mats.pineLeaf,
    fir: mats.firLeaf,
  };

  const scene = new THREE.Scene();
  const renderOrder: { kind: TreeKind; vi: number; col: number; row: number }[] = [];
  for (let k = 0; k < kinds.length; k++) {
    for (let vi = 0; vi < 2; vi++) {
      const idx = k * 2 + vi;
      renderOrder.push({ kind: kinds[k], vi, col: idx % COLS, row: Math.floor(idx / COLS) });
    }
  }

  // 保存渲染器状态
  const prevTarget = renderer.getRenderTarget();
  const prevAutoClear = renderer.autoClear;
  const prevClearColor = new THREE.Color();
  renderer.getClearColor(prevClearColor);
  const prevClearAlpha = renderer.getClearAlpha();
  const prevScissorTest = renderer.getScissorTest();
  const prevViewport = new THREE.Vector4();
  const prevScissor = new THREE.Vector4();
  renderer.getViewport(prevViewport);
  renderer.getScissor(prevScissor);

  renderer.setRenderTarget(rt);
  renderer.setClearColor(0x000000, 0);
  renderer.setScissorTest(true);
  renderer.autoClear = false;

  const trunkBasic = new THREE.MeshBasicMaterial({
    map: mats.bark.map,
    color: 0xffffff,
    vertexColors: true,
    side: THREE.FrontSide,
    fog: false,
  });

  for (const item of renderOrder) {
    const def = variants[item.kind][item.vi];
    const base = extractBase(canopyBase[item.kind]);
    const canopyBasic = new THREE.MeshBasicMaterial({
      map: base.map,
      color: base.color,
      alphaTest: base.alphaTest,
      vertexColors: true,
      side: THREE.DoubleSide,
      fog: false,
    });
    // 清理临时场景
    while (scene.children.length) scene.remove(scene.children[0]);
    const group = new THREE.Group();
    group.rotation.y = 0.55;
    const trunkMesh = new THREE.Mesh(def.near.trunk, trunkBasic);
    const canopyMesh = new THREE.Mesh(def.near.canopy, canopyBasic);
    group.add(trunkMesh, canopyMesh);
    scene.add(group);

    const frameH = def.height * 1.13;
    const halfH = frameH * 0.5;
    const halfW = halfH * (CW / CH);
    const cam = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.1, 90);
    cam.position.set(0, halfH, 40);
    cam.lookAt(0, halfH, 0);
    cam.updateProjectionMatrix();

    const x = item.col * CW;
    const y = (ROWS - 1 - item.row) * CH; // WebGL viewport 原点在左下
    renderer.setViewport(x, y, CW, CH);
    renderer.setScissor(x, y, CW, CH);
    renderer.clear(true, true, true);
    renderer.render(scene, cam);
    canopyBasic.dispose();
  }

  // 恢复渲染器状态
  renderer.setRenderTarget(prevTarget);
  renderer.setClearColor(prevClearColor, prevClearAlpha);
  renderer.setScissorTest(prevScissorTest);
  renderer.setViewport(prevViewport);
  renderer.setScissor(prevScissor);
  renderer.autoClear = prevAutoClear;
  trunkBasic.dispose();
  while (scene.children.length) scene.remove(scene.children[0]);

  const cells = {} as Record<TreeKind, ImpostorCell[]>;
  for (const k of kinds) cells[k] = [];
  for (const item of renderOrder) {
    // 行号从顶部计：item.row 0 在 v 高半区
    const u0 = item.col / COLS;
    const u1 = (item.col + 1) / COLS;
    const v0 = 1 - (item.row + 1) / ROWS;
    const v1 = 1 - item.row / ROWS;
    cells[item.kind][item.vi] = { u0, v0, u1, v1, aspect: CW / CH };
  }

  const makeMaterial = () => {
    return new THREE.ShaderMaterial({
      uniforms: {
        tAtlas: { value: rt.texture },
        uAlphaTest: { value: 0.3 },
        uSunDir: coniferLightUniforms.uSunDir,
        uSunColor: coniferLightUniforms.uSunColor,
        uHemiSky: coniferLightUniforms.uHemiSky,
        uHemiGround: coniferLightUniforms.uHemiGround,
        uFogColor: coniferLightUniforms.uFogColor,
        uFogDensity: coniferLightUniforms.uFogDensity,
        uCamPos: coniferLightUniforms.uCamPos,
        uTime: windUniforms.uTime,
        uWind: windUniforms.uWind,
        uFade: { value: 1 },
      },
      vertexShader: LOD2_VERT,
      fragmentShader: LOD2_FRAG,
      side: THREE.DoubleSide,
      vertexColors: true,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      fog: false,
    });
  };

  return {
    texture: rt.texture,
    cells,
    makeFadeMaterial: () => {
      const material = makeMaterial();
      return {
        material,
        setFade: (v: number) => {
          material.uniforms.uFade.value = v;
        },
      };
    },
  };
}
