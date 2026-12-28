import * as THREE from 'three';
import { POOL } from '../world/config';
import type { SkyState } from '../world/sky';

/**
 * HDR 渲染管线（性能优化版）：
 *   1. 平面反射（可选 / 可降频，仅在靠近水体时执行，小分辨率 RT）
 *   2. 不透明主场景 → sceneRT（HalfFloat HDR + 深度纹理），同时按需更新阴影
 *   3. 背景 + 深度重建 → beautyRT（采样 sceneRT 的颜色与深度，无需额外拷贝 RT）
 *   4. 水体与透明特效（layer 1）叠加进 beautyRT（可安全采样 sceneRT 颜色/深度）
 *   5. 最终合成：轻量神光 + 简化 FXAA + ACES 色调映射 + 调色
 *
 * 所有内置 PBR 材质都工作在线性 HDR 空间，最终统一由第 5 步映射到 sRGB。
 * 管线同时统计每一遍的 Draw Call / 三角形数量，并在设备支持时通过
 * EXT_disjoint_timer_query_webgl2 采集各通道真实 GPU 耗时。
 */
export const EFFECT_LAYER = 1;

interface PipelineOptions {
  lowQuality?: boolean;
}

export interface PassFrameStat {
  calls: number;
  triangles: number;
  ms: number;
}

export interface GpuPassStat {
  ms: number;
  ema: number;
}

/** 基于 EXT_disjoint_timer_query_webgl2 的轻量 GPU 计时器 */
class GpuProfiler {
  readonly supported: boolean;
  enabled = false;
  private gl: WebGL2RenderingContext;
  private ext: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null = null;
  private pools = new Map<string, { q: WebGLQuery; busy: boolean }[]>();
  private active: { name: string; q: WebGLQuery; t0: number } | null = null;
  private results = new Map<string, GpuPassStat>();
  private lastActive = new Map<string, number>();
  private frameSlot = 0;
  private frameCounter = 0;

  constructor(renderer: THREE.WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    const ext = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.ext = ext || null;
    this.supported = !!ext;
  }

  begin(name: string) {
    if (!this.enabled || !this.ext) return;
    this.lastActive.set(name, this.frameCounter);
    let pool = this.pools.get(name);
    if (!pool) {
      pool = [];
      for (let i = 0; i < 3; i++) pool.push({ q: this.gl.createQuery() as WebGLQuery, busy: false });
      this.pools.set(name, pool);
    }
    const slot = pool[this.frameSlot % pool.length];
    if (slot.busy) {
      // 尝试回收上一轮结果，仍不可用则本帧跳过该通道计时
      if (!this.tryCollect(name, slot)) {
        this.active = null;
        return;
      }
    }
    const ext = this.ext;
    this.gl.beginQuery(ext.TIME_ELAPSED_EXT, slot.q);
    this.active = { name, q: slot.q, t0: performance.now() };
    (slot as { busy: boolean; cur?: boolean }).cur = true;
  }

  end() {
    if (!this.active || !this.ext) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.active = null;
  }

  endFrame() {
    this.frameCounter++;
    this.frameSlot = (this.frameSlot + 1) % 3;
    this.poll();
  }

  private tryCollect(name: string, slot: { q: WebGLQuery; busy: boolean; cur?: boolean }): boolean {
    const gl = this.gl;
    const ext = this.ext!;
    if (!slot.busy || slot.cur) return false;
    const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) as boolean;
    const available = gl.getQueryParameter(slot.q, gl.QUERY_RESULT_AVAILABLE) as boolean;
    if (!available || disjoint) {
      if (available) slot.busy = false;
      return false;
    }
    const ns = gl.getQueryParameter(slot.q, gl.QUERY_RESULT) as number;
    const ms = ns / 1e6;
    const prev = this.results.get(name) || { ms: 0, ema: ms };
    prev.ms = ms;
    prev.ema = prev.ema * 0.85 + ms * 0.15;
    this.results.set(name, prev);
    slot.busy = false;
    return true;
  }

  poll() {
    this.pools.forEach((pool, name) => {
      for (const slot of pool) this.tryCollect(name, slot);
    });
  }

  beginFrame() {
    // 标记本轮将使用的槽位为非“当前”，让上上帧的结果可以被回收
    this.pools.forEach((pool, name) => {
      const slot = pool[this.frameSlot % pool.length] as { q: WebGLQuery; busy: boolean; cur?: boolean };
      if (slot.busy) {
        // 尝试收集；成功后该槽位可用于本帧
        this.tryCollect(name, slot);
      }
      if (!slot.busy) slot.cur = false;
    });
  }

  markBusy() {
    // 每帧结束后把刚使用的槽位标记为 busy
    this.pools.forEach((pool, name) => {
      for (const slot of pool) {
        const s = slot as { q: WebGLQuery; busy: boolean; cur?: boolean };
        if (s.cur) {
          s.cur = false;
          s.busy = true;
        }
      }
    });
  }

  setEnabled(v: boolean) {
    this.enabled = v && this.supported;
  }

  getStats(): { supported: boolean; enabled: boolean; totalMs: number; passes: Record<string, GpuPassStat> } {
    const passes: Record<string, GpuPassStat> = {};
    let total = 0;
    // 只统计最近 2 帧内实际执行过的通道，避免已跳过的通道（如远离水体时的 reflection）残留旧 EMA
    this.results.forEach((v, k) => {
      const active = this.enabled && this.frameCounter - (this.lastActive.get(k) ?? -99) <= 2;
      if (!active) return;
      passes[k] = { ms: +v.ms.toFixed(3), ema: +v.ema.toFixed(3) };
      total += v.ema;
    });
    return { supported: this.supported, enabled: this.enabled, totalMs: +total.toFixed(3), passes };
  }
}

export class RenderPipeline {
  readonly sceneRT: THREE.WebGLRenderTarget;
  readonly beautyRT: THREE.WebGLRenderTarget;
  readonly reflectionRT: THREE.WebGLRenderTarget;
  readonly reflectionCamera: THREE.PerspectiveCamera;
  readonly reflectionMatrix = new THREE.Matrix4();
  /** 当前帧反射是否有效（1=有效，0=摄像机在水下或关闭） */
  reflectionValid = 1;
  /** 当前帧使用的镜面高度（水潭或玩家附近河面） */
  reflectionPlaneY = POOL.waterY;

  /** 每帧渲染统计（各通道 Draw Call / 三角形 / CPU 提交耗时） */
  frameStats: {
    passes: Record<string, PassFrameStat>;
    calls: number;
    triangles: number;
  } = { passes: {}, calls: 0, triangles: 0 };

  lowQuality: boolean;
  fxaa = true;
  /** 调试叠加层（Water Debug Mode 等），非 0 时在 effects 通道额外渲染该层 */
  debugLayer = 0;
  /** 反射刷新间隔（帧）：1 = 每帧，2 = 每两帧 */
  reflectionInterval = 2;
  /** 阴影刷新间隔（帧） */
  shadowInterval = 1;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  width = 1;
  height = 1;

  private backdropScene: THREE.Scene;
  private backdropMat: THREE.ShaderMaterial;
  private finalScene: THREE.Scene;
  private finalMat: THREE.ShaderMaterial;
  private finalCam: THREE.OrthographicCamera;

  private plane: THREE.Plane;
  private clipPlane = new THREE.Vector4();
  private q = new THREE.Vector4();
  private planePos = new THREE.Vector3(0, POOL.waterY, 0);
  private planeNormal = new THREE.Vector3(0, 1, 0);
  private tmpView = new THREE.Vector3();
  private tmpTarget = new THREE.Vector3();
  private tmpLook = new THREE.Vector3();
  private tmpRot = new THREE.Matrix4();
  private sunWorld = new THREE.Vector3();
  private white = new THREE.Color(1, 1, 1);

  private gpu: GpuProfiler;
  private frame = 0;
  private lastShadowFrame = -999;
  private lastReflectionFrame = -999;
  private lastReflectionPlane = POOL.waterY;
  private lastReflectionEnabled = false;
  private reflPos = new THREE.Vector3(1e9, 1e9, 1e9);
  private reflQuat = new THREE.Quaternion();

  constructor(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera, opts: PipelineOptions = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.lowQuality = opts.lowQuality ?? false;
    this.gpu = new GpuProfiler(renderer);

    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    this.width = Math.max(2, size.x);
    this.height = Math.max(2, size.y);

    const rtBase = {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      generateMipmaps: false,
    };
    this.sceneRT = new THREE.WebGLRenderTarget(this.width, this.height, rtBase);
    this.sceneRT.depthTexture = new THREE.DepthTexture(this.width, this.height);
    this.sceneRT.depthTexture.minFilter = THREE.NearestFilter;
    this.sceneRT.depthTexture.magFilter = THREE.NearestFilter;
    this.sceneRT.depthTexture.format = THREE.DepthFormat;
    this.sceneRT.depthTexture.type = THREE.UnsignedIntType;

    // 合成缓冲：以不透明颜色 + 复制的深度初始化，再叠加水体与透明特效
    this.beautyRT = new THREE.WebGLRenderTarget(this.width, this.height, {
      ...rtBase,
      depthBuffer: true,
    });

    this.reflectionRT = new THREE.WebGLRenderTarget(640, 360, {
      ...rtBase,
      depthBuffer: true,
    });
    this.reflectionCamera = new THREE.PerspectiveCamera();
    this.reflectionCamera.layers.set(0);
    this.plane = new THREE.Plane();

    // 背景 + 深度初始化 pass：直接采样 sceneRT 的颜色与深度（无需拷贝 RT）
    this.backdropScene = new THREE.Scene();
    this.backdropMat = new THREE.ShaderMaterial({
      uniforms: {
        tColor: { value: this.sceneRT.texture },
        tDepth: { value: this.sceneRT.depthTexture },
      },
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D tColor;
        uniform sampler2D tDepth;
        varying vec2 vUv;
        void main() {
          gl_FragColor = vec4(texture2D(tColor, vUv).rgb, 1.0);
          gl_FragDepth = texture2D(tDepth, vUv).x;
        }
      `,
      // 注意：WebGL 在 depthTest=false 时不会写入深度缓冲，因此这里必须开启深度测试（Always 通过），
      // 才能把 gl_FragDepth = 场景深度 真正写入 beautyRT，供后续 effects 通道遮挡水体 / 瀑布 / 粒子
      depthTest: true,
      depthFunc: THREE.AlwaysDepth,
      depthWrite: true,
    });
    const backdropQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.backdropMat);
    backdropQuad.frustumCulled = false;
    this.backdropScene.add(backdropQuad);

    // 最终合成 pass
    this.finalScene = new THREE.Scene();
    this.finalCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.finalMat = new THREE.ShaderMaterial({
      uniforms: {
        tScene: { value: this.beautyRT.texture },
        uResolution: { value: new THREE.Vector2(this.width, this.height) },
        uTexel: { value: new THREE.Vector2(1 / this.width, 1 / this.height) },
        uSunUv: { value: new THREE.Vector2(0.5, 0.5) },
        uSunColor: { value: new THREE.Color(1, 0.85, 0.65) },
        uSunVisible: { value: 1 },
        uGodRay: { value: 0.9 },
        uExposure: { value: 1.0 },
        uTime: { value: 0 },
        uFxaa: { value: 1 },
        uGradeTint: { value: new THREE.Color(1, 0.995, 0.985) },
        uVignette: { value: 0.32 },
      },
      vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`,
      fragmentShader: FINAL_FRAGMENT,
      depthTest: false,
      depthWrite: false,
    });
    const finalQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.finalMat);
    finalQuad.frustumCulled = false;
    this.finalScene.add(finalQuad);

    this.resize(this.width, this.height);
  }

  get gpuProfiler() {
    return this.gpu;
  }

  setSize(width: number, height: number) {
    width = Math.max(2, Math.floor(width));
    height = Math.max(2, Math.floor(height));
    if (width === this.width && height === this.height) return;
    this.resize(width, height);
  }

  private resize(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.sceneRT.setSize(width, height);
    this.beautyRT.setSize(width, height);
    const aspect = this.camera.aspect || width / height;
    const rw = this.lowQuality ? 448 : 640;
    const rh = Math.max(252, Math.round(rw / Math.max(0.5, aspect)));
    this.reflectionRT.setSize(rw, rh);
    this.finalMat.uniforms.uResolution.value.set(width, height);
    this.finalMat.uniforms.uTexel.value.set(1 / width, 1 / height);
  }

  /** 设置本帧镜面高度（水潭平面或玩家附近河面） */
  setReflectionPlane(y: number) {
    this.reflectionPlaneY = y;
  }

  /** 根据当前主摄像机更新镜面反射相机 */
  private updateReflectionCamera(): boolean {
    const camera = this.camera;
    camera.updateMatrixWorld();
    const normal = this.planeNormal;
    const planePos = this.planePos.set(0, this.reflectionPlaneY, 0);

    // 摄像机在水平面以下则不渲染反射
    this.tmpView.copy(planePos).sub(camera.position);
    if (this.tmpView.dot(normal) > -0.05) return false;

    this.tmpView.reflect(normal).negate().add(planePos);
    const rc = this.reflectionCamera;
    rc.position.copy(this.tmpView);

    this.tmpRot.extractRotation(camera.matrixWorld);
    this.tmpLook.set(0, 0, -1).applyMatrix4(this.tmpRot).add(camera.position);
    this.tmpTarget.copy(planePos).sub(this.tmpLook).reflect(normal).negate().add(planePos);
    rc.up.set(0, 1, 0).applyMatrix4(this.tmpRot).reflect(normal);
    rc.lookAt(this.tmpTarget);
    rc.near = camera.near;
    rc.far = camera.far;
    rc.updateMatrixWorld();
    rc.projectionMatrix.copy(camera.projectionMatrix);

    this.reflectionMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
    this.reflectionMatrix.multiply(rc.projectionMatrix);
    this.reflectionMatrix.multiply(rc.matrixWorldInverse);

    // 斜裁剪近平面：剔除镜面以下的几何体
    this.plane.setFromNormalAndCoplanarPoint(normal, planePos);
    this.plane.applyMatrix4(rc.matrixWorldInverse);
    this.clipPlane.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    const pm = rc.projectionMatrix;
    const q = this.q;
    q.x = (Math.sign(this.clipPlane.x) + pm.elements[8]) / pm.elements[0];
    q.y = (Math.sign(this.clipPlane.y) + pm.elements[9]) / pm.elements[5];
    q.z = -1.0;
    q.w = (1.0 + pm.elements[10]) / pm.elements[14];
    this.clipPlane.multiplyScalar(2.0 / this.clipPlane.dot(q));
    pm.elements[2] = this.clipPlane.x;
    pm.elements[6] = this.clipPlane.y;
    pm.elements[10] = this.clipPlane.z + 1.0 - 0.003;
    pm.elements[14] = this.clipPlane.w;
    rc.projectionMatrixInverse.copy(pm).invert();
    return true;
  }

  private beginPassStats() {
    const r = this.renderer;
    return { calls: r.info.render.calls, triangles: r.info.render.triangles, t0: performance.now() };
  }

  private endPassStats(name: string, start: { calls: number; triangles: number; t0: number }) {
    const r = this.renderer;
    this.frameStats.passes[name] = {
      calls: r.info.render.calls - start.calls,
      triangles: r.info.render.triangles - start.triangles,
      ms: +(performance.now() - start.t0).toFixed(3),
    };
  }

  /**
   * 执行完整一帧渲染。
   * @param elapsed 全局动画时间
   * @param sky 当前天空状态（已在本帧更新）
   * @param reflectionEnabled 是否更新镜面反射
   * @param shadowWanted 本帧是否允许刷新阴影贴图
   */
  render(elapsed: number, sky: SkyState, reflectionEnabled = true, shadowWanted = true) {
    const r = this.renderer;
    const camera = this.camera;
    this.frame++;
    this.frameStats.passes = {};
    this.frameStats.calls = 0;
    this.frameStats.triangles = 0;

    this.gpu.beginFrame();
    const canReflect = reflectionEnabled && !this.lowQuality ? this.updateReflectionCamera() : false;
    const planeChanged = Math.abs(this.reflectionPlaneY - this.lastReflectionPlane) > 0.02 || reflectionEnabled !== this.lastReflectionEnabled;
    // 镜头静止且镜面不变时复用已有反射贴图；仅在镜头移动/转动、镜面变化或每隔 30 帧兜底刷新时重绘
    const camMoved =
      camera.position.distanceToSquared(this.reflPos) > 0.0064 ||
      1 - Math.abs(camera.quaternion.dot(this.reflQuat)) > 0.000012;
    const doReflection =
      canReflect &&
      (planeChanged ||
        (camMoved && this.frame - this.lastReflectionFrame >= Math.max(1, this.reflectionInterval)) ||
        this.frame - this.lastReflectionFrame >= 150);
    this.lastReflectionEnabled = reflectionEnabled;
    if (doReflection) {
      this.lastReflectionFrame = this.frame;
      this.lastReflectionPlane = this.reflectionPlaneY;
      this.reflPos.copy(camera.position);
      this.reflQuat.copy(camera.quaternion);
      this.reflectionValid = 1;
    } else if (!canReflect && !reflectionEnabled) {
      this.reflectionValid = 0;
    } else if (canReflect) {
      // 复用上一帧/上一轮反射贴图，矩阵保持为当前帧镜像相机
      this.reflectionValid = 1;
    } else {
      this.reflectionValid = 0;
    }

    // 阴影按需刷新（间隔 + 相机移动由 main 通过 shadowWanted 控制）
    const doShadow = shadowWanted && this.frame - this.lastShadowFrame >= Math.max(1, this.shadowInterval);
    if (doShadow) {
      r.shadowMap.needsUpdate = true;
      this.lastShadowFrame = this.frame;
    } else {
      r.shadowMap.needsUpdate = false;
    }
    r.autoClear = true;

    // 1. 反射 pass（小分辨率，清屏色用天空中间色）
    if (doReflection) {
      this.gpu.begin('reflection');
      const st = this.beginPassStats();
      camera.layers.set(0);
      r.setRenderTarget(this.reflectionRT);
      r.setClearColor(sky.midSky, 1);
      r.clear();
      r.render(this.scene, this.reflectionCamera);
      r.setClearColor(0x000000, 1);
      this.endPassStats('reflection', st);
      this.gpu.end();
    }

    // 2. 不透明主场景（Layer 0：核心景物 + Layer 2：林下植被 / 远景轮廓等非反射层）
    this.gpu.begin('opaque');
    let st = this.beginPassStats();
    camera.layers.set(0);
    camera.layers.enable(2);
    r.setRenderTarget(this.sceneRT);
    r.clear();
    r.render(this.scene, camera);
    this.endPassStats('opaque', st);
    this.gpu.end();

    // 3. 背景 + 深度重建（直接采样 sceneRT 颜色与深度写入 beautyRT）
    this.gpu.begin('backdrop');
    st = this.beginPassStats();
    r.setRenderTarget(this.beautyRT);
    r.clear();
    r.render(this.backdropScene, this.finalCam);
    this.endPassStats('backdrop', st);
    this.gpu.end();

    // 4. 水体与透明特效叠加进 beautyRT（复用不透明深度，可安全采样 sceneRT / 反射贴图）
    this.gpu.begin('effects');
    st = this.beginPassStats();
    r.autoClear = false;
    camera.layers.set(EFFECT_LAYER);
    if (this.debugLayer > 0) camera.layers.enable(this.debugLayer);
    r.setRenderTarget(this.beautyRT);
    r.render(this.scene, camera);
    r.autoClear = true;
    camera.layers.set(0);
    this.endPassStats('effects', st);
    this.gpu.end();

    // 5. 最终合成到屏幕
    this.gpu.begin('final');
    st = this.beginPassStats();
    const u = this.finalMat.uniforms;
    const sunDir = sky.sunDir;
    this.sunWorld.copy(camera.position).addScaledVector(sunDir, 500);
    this.sunWorld.project(camera);
    const fwdDot = this.tmpLook.set(0, 0, -1).applyQuaternion(camera.quaternion).dot(sunDir);
    const visible = fwdDot > 0.02 && this.sunWorld.z < 1 ? 1 : 0;
    u.uSunUv.value.set(this.sunWorld.x * 0.5 + 0.5, this.sunWorld.y * 0.5 + 0.5);
    u.uSunVisible.value = visible;
    u.uSunColor.value.copy(sky.sunColor).lerp(this.white, 0.25);
    u.uGodRay.value = sky.godRay;
    u.uExposure.value = sky.exposure;
    u.uTime.value = elapsed;
    u.uFxaa.value = this.fxaa ? 1 : 0;

    r.setRenderTarget(null);
    r.clear();
    r.render(this.finalScene, this.finalCam);
    this.endPassStats('final', st);
    this.gpu.end();

    this.gpu.markBusy();
    this.gpu.endFrame();

    let calls = 0;
    let triangles = 0;
    const passes = this.frameStats.passes;
    for (const k in passes) {
      calls += passes[k].calls;
      triangles += passes[k].triangles;
    }
    this.frameStats.calls = calls;
    this.frameStats.triangles = triangles;
  }

  dispose() {
    this.sceneRT.dispose();
    this.beautyRT.dispose();
    this.reflectionRT.dispose();
  }
}

const FINAL_FRAGMENT = /* glsl */ `
uniform sampler2D tScene;
uniform vec2 uResolution;
uniform vec2 uTexel;
uniform vec2 uSunUv;
uniform vec3 uSunColor;
uniform float uSunVisible;
uniform float uGodRay;
uniform float uExposure;
uniform float uTime;
uniform float uFxaa;
uniform vec3 uGradeTint;
uniform float uVignette;
varying vec2 vUv;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

vec3 acesFilm(vec3 x) {
  const float a = 2.51;
  const float b = 0.03;
  const float c = 2.43;
  const float d = 0.59;
  const float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

vec3 toSRGB(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}

vec3 grade(vec3 hdr) {
  hdr = acesFilm(hdr * uExposure);
  float l = luma(hdr);
  hdr = mix(vec3(l), hdr, 1.13);
  hdr *= uGradeTint;
  hdr = mix(hdr, hdr * vec3(0.97, 1.0, 1.035), (1.0 - smoothstep(0.0, 0.35, l)) * 0.55);
  hdr = mix(hdr, hdr * vec3(1.035, 1.0, 0.965), smoothstep(0.55, 1.0, l) * 0.35);
  return hdr;
}

float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

void main() {
  vec2 uv = vUv;
  vec3 col = texture2D(tScene, uv).rgb;

  // --- 轻量屏幕空间体积神光（仅在太阳位于视野内时执行，8 次采样）---
  vec2 sunOn = step(vec2(-0.12), uSunUv) * step(uSunUv, vec2(1.12));
  if (uGodRay > 0.001 && uSunVisible > 0.5 && sunOn.x * sunOn.y > 0.5) {
    vec2 delta = (uSunUv - uv) * (0.92 / 6.0);
    vec2 suv = uv;
    vec3 acc = vec3(0.0);
    float decay = 1.0;
    float wsum = 0.0;
    for (int i = 0; i < 6; i++) {
      suv += delta * (0.74 + float(i) * 0.105);
      vec3 s = texture2D(tScene, clamp(suv, vec2(0.001), vec2(0.999))).rgb;
      float m = smoothstep(2.2, 8.5, luma(s));
      acc += s * m * decay;
      wsum += decay;
      decay *= 0.86;
    }
    vec3 rays = acc / max(wsum, 1e-4);
    float sunProx = smoothstep(1.15, 0.15, length((uv - uSunUv) * vec2(uResolution.x / uResolution.y, 1.0)) * 0.8);
    col += rays * uSunColor * uGodRay * (0.12 + sunProx * 0.5);
  }

  // --- 轻量 FXAA：4 邻域亮度梯度，在 HDR 空间沿边缘方向混合 ---
  if (uFxaa > 0.5) {
    vec3 cN = texture2D(tScene, uv + vec2(0.0, uTexel.y)).rgb;
    vec3 cS = texture2D(tScene, uv - vec2(0.0, uTexel.y)).rgb;
    vec3 cE = texture2D(tScene, uv + vec2(uTexel.x, 0.0)).rgb;
    vec3 cW = texture2D(tScene, uv - vec2(uTexel.x, 0.0)).rgb;
    float lM = luma(col), lN = luma(cN), lS = luma(cS), lE = luma(cE), lW = luma(cW);
    float lMin = min(lM, min(min(lN, lS), min(lE, lW)));
    float lMax = max(lM, max(max(lN, lS), max(lE, lW)));
    float range = lMax - lMin;
    if (range > 0.12) {
      float gx = abs(lE - lW) + abs(lN - lM) * 0.5;
      float gy = abs(lN - lS) + abs(lE - lM) * 0.5;
      vec3 blend = gx < gy ? (cE + cW) * 0.5 : (cN + cS) * 0.5;
      col = mix(col, blend, smoothstep(0.12, 0.4, range) * 0.45);
    }
  }

  col = grade(col);
  col = toSRGB(col);
  vec2 vc = (uv - 0.5);
  float vig = smoothstep(0.92, 0.28, length(vc));
  col *= mix(1.0 - uVignette, 1.0, vig);
  col += (hash12(uv * uResolution + fract(uTime) * 91.7) - 0.5) * 0.016;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;
