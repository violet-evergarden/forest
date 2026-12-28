import * as THREE from 'three';
import { clamp, lerp } from '../core/noise';
import { POOL, WORLD, poolMetric, regionAt, river, type BiomeId } from '../world/config';
import { heightAt } from '../world/heightfield';
import type { ColliderGrid } from './colliders';

export interface PlayerState {
  x: number;
  y: number;
  z: number;
  speed: number;
  inWater: boolean;
  waterDepth: number;
  region: BiomeId;
  distanceToWater: number;
  boating?: boolean;
}

/**
 * 第一人称探索控制器：WASD 移动、鼠标视角、滚轮缩放视野、
 * 地形碰撞、树木岩石碰撞、涉水与跳跃。
 */
export class FirstPersonController {
  readonly camera: THREE.PerspectiveCamera;
  readonly colliders: ColliderGrid;

  yaw: number;
  pitch: number;
  position = new THREE.Vector3(); // 脚底位置
  velocity = new THREE.Vector3();
  eyeHeight = 1.72;
  radius = 0.42;
  fov = 67;
  targetFov = 67;
  sensitivity = 0.0021;
  locked = false;
  /** 未锁定时也允许键盘移动（用于自动化测试/无鼠标环境） */
  freeMove = false;
  enabled = true;
  /** 传送后生效 */
  grounded = true;

  private keys = new Set<string>();
  private jumpVel = 0;
  private jumpOffset = 0;
  private bobPhase = 0;
  private camY = 0;
  private drawEl: HTMLElement;
  private tmp = { x: 0, z: 0, hit: false };
  private onLockChange?: (locked: boolean) => void;
  private onFovChange?: (fov: number) => void;
  private element: HTMLElement;

  constructor(
    camera: THREE.PerspectiveCamera,
    colliders: ColliderGrid,
    element: HTMLElement,
    callbacks: { onLockChange?: (locked: boolean) => void; onFovChange?: (fov: number) => void } = {},
  ) {
    this.camera = camera;
    this.colliders = colliders;
    this.element = element;
    this.drawEl = element;
    this.onLockChange = callbacks.onLockChange;
    this.onFovChange = callbacks.onFovChange;
    this.camera.rotation.order = 'YXZ';
    this.yaw = WORLD.spawn.yaw;
    this.pitch = WORLD.spawn.pitch;
    this.teleport(WORLD.spawn.x, WORLD.spawn.z, this.yaw, this.pitch);
    this.bind();
  }

  teleport(x: number, z: number, yaw = this.yaw, pitch = this.pitch) {
    this.yaw = yaw;
    this.pitch = pitch;
    const info = river.query(x, z);
    const pm = poolMetric(x, z);
    let ground = heightAt(x, z);
    // 如果位于水面以下，则站在水底或浮于水中
    const waterY = pm.r < pm.edge + 2.3 ? POOL.waterY : info.dist < info.halfWidth * 1.08 ? info.surfaceY : -Infinity;
    if (Number.isFinite(waterY) && ground < waterY) {
      ground = Math.max(ground, waterY - 1.05);
    }
    this.position.set(x, ground, z);
    this.velocity.set(0, 0, 0);
    this.jumpOffset = 0;
    this.jumpVel = 0;
    this.camY = this.position.y + this.eyeHeight;
    this.camera.position.set(x, this.camY, z);
    this.camera.rotation.set(this.pitch, this.yaw, 0);
  }

  /** 传送到指定世界坐标并面向目标点（调试 / 截图用） */
  teleportLookAt(x: number, z: number, tx: number, tz: number, pitch = 0) {
    const dx = tx - x;
    const dz = tz - z;
    const yaw = Math.atan2(-dx, -dz);
    this.teleport(x, z, yaw, pitch);
  }

  private bind() {
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.element;
      if (!this.locked) this.keys.clear();
      this.onLockChange?.(this.locked);
    });
    document.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.yaw -= e.movementX * this.sensitivity;
      this.pitch -= e.movementY * this.sensitivity;
      this.pitch = clamp(this.pitch, -1.42, 1.42);
    });
    this.element.addEventListener('wheel', (e) => {
      if (!this.locked && !this.freeMove) return;
      e.preventDefault();
      this.targetFov = clamp(this.targetFov + Math.sign(e.deltaY) * 3.0, 42, 86);
      this.onFovChange?.(this.targetFov);
    }, { passive: false });
    window.addEventListener('keydown', (e) => {
      if (e.repeat) return;
      const code = e.code;
      if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space'].includes(code)) {
        if (this.locked || this.freeMove) {
          this.keys.add(code);
          if (code === 'Space') e.preventDefault();
        }
      }
    });
    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });
    window.addEventListener('blur', () => this.keys.clear());
  }

  requestLock() {
    const el = this.element as HTMLElement & { requestPointerLock?: (opts?: { unadjustedMovement?: boolean }) => Promise<void> | void };
    try {
      const res = el.requestPointerLock?.();
      if (res && typeof (res as Promise<void>).catch === 'function') {
        (res as Promise<void>).catch(() => {
          // 某些浏览器需要普通调用
          try {
            el.requestPointerLock?.();
          } catch {
            /* noop */
          }
        });
      }
    } catch {
      /* noop */
    }
  }

  exitLock() {
    if (document.pointerLockElement) document.exitPointerLock();
  }

  private moveInput(): { x: number; z: number; sprint: boolean; jump: boolean } {
    let f = 0;
    let s = 0;
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) f += 1;
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) f -= 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) s += 1;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) s -= 1;
    const len = Math.hypot(f, s);
    if (len > 1) {
      f /= len;
      s /= len;
    }
    const sprint = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    const jump = this.keys.has('Space');
    return { x: s, z: f, sprint, jump };
  }

  /** 设置虚拟按键（供无障碍/自动化测试调用） */
  setVirtualKeys(codes: string[]) {
    this.keys = new Set(codes);
  }

  update(dt: number): PlayerState {
    dt = Math.min(dt, 0.05);
    const input = this.enabled ? this.moveInput() : { x: 0, z: 0, sprint: false, jump: false };
    const sinY = Math.sin(this.yaw);
    const cosY = Math.cos(this.yaw);
    // 前向 = (-sin yaw, -cos yaw)，右向 = (cos yaw, -sin yaw)
    let dirX = -sinY * input.z + cosY * input.x;
    let dirZ = -cosY * input.z - sinY * input.x;
    const len = Math.hypot(dirX, dirZ);
    if (len > 1) {
      dirX /= len;
      dirZ /= len;
    }

    const info = river.query(this.position.x, this.position.z);
    const pm = poolMetric(this.position.x, this.position.z);
    const inWater = info.dist < info.halfWidth * 1.05 || pm.r < pm.edge + 2.3;
    const wadeDepth = inWater
      ? pm.r < pm.edge + 2.3
        ? clamp(POOL.waterY - heightAt(this.position.x, this.position.z), 0, 4)
        : clamp(info.surfaceY - heightAt(this.position.x, this.position.z), 0, 4)
      : 0;
    const wadeFactor = 1 - clamp(wadeDepth / 2.2, 0, 1) * 0.42;
    const maxSpeed = (input.sprint ? 8.4 : 4.8) * wadeFactor;
    const accel = input.sprint ? 34 : 26;
    const targetVx = dirX * maxSpeed;
    const targetVz = dirZ * maxSpeed;
    const blend = 1 - Math.exp(-accel * dt * 0.35);
    this.velocity.x = lerp(this.velocity.x, targetVx, blend);
    this.velocity.z = lerp(this.velocity.z, targetVz, blend);
    // 无输入时快速减速
    if (len < 0.01) {
      const damp = Math.exp(-9 * dt);
      this.velocity.x *= damp;
      this.velocity.z *= damp;
    }

    const curGround = heightAt(this.position.x, this.position.z);
    let nx = this.position.x + this.velocity.x * dt;
    let nz = this.position.z + this.velocity.z * dt;

    // 世界边界
    const r = Math.hypot(nx, nz);
    if (r > WORLD.playRadius) {
      const k = WORLD.playRadius / r;
      nx *= k;
      nz *= k;
    }

    // 地形阻挡：无法攀爬陡崖或巨岩
    const stepGround = heightAt(nx, nz);
    const maxStep = 1.15;
    if (stepGround - curGround > maxStep && this.jumpOffset < 0.25) {
      // 尝试沿单轴滑动
      const tryX = heightAt(nx, this.position.z) - curGround;
      const tryZ = heightAt(this.position.x, nz) - curGround;
      if (tryX <= maxStep && Math.abs(this.velocity.x) > 0.05) {
        nz = this.position.z;
        this.velocity.z = 0;
      } else if (tryZ <= maxStep && Math.abs(this.velocity.z) > 0.05) {
        nx = this.position.x;
        this.velocity.x = 0;
      } else {
        nx = this.position.x;
        nz = this.position.z;
        this.velocity.x = 0;
        this.velocity.z = 0;
      }
    }

    // 碰撞体推出（树干、岩石、倒木、古树）
    const res = this.colliders.resolve(nx, nz, this.radius, this.tmp);
    nx = res.x;
    nz = res.z;
    if (res.hit) {
      // 将速度中指向障碍物的分量消去，实现顺滑滑动
      const movedX = nx - this.position.x;
      const movedZ = nz - this.position.z;
      if (dt > 0) {
        this.velocity.x = movedX / dt;
        this.velocity.z = movedZ / dt;
      }
    }

    this.position.x = nx;
    this.position.z = nz;

    // 地形高度与涉水浮力
    const ground = heightAt(nx, nz);
    const info2 = river.query(nx, nz);
    const pm2 = poolMetric(nx, nz);
    let effectiveGround = ground;
    let wDepth = 0;
    if (pm2.r < pm2.edge + 2.3 && ground < POOL.waterY) {
      wDepth = POOL.waterY - ground;
      effectiveGround = Math.max(ground, POOL.waterY - 1.05);
    } else if (info2.dist < info2.halfWidth * 1.08 && ground < info2.surfaceY) {
      wDepth = info2.surfaceY - ground;
      effectiveGround = Math.max(ground, info2.surfaceY - 1.05);
    }
    this.grounded = effectiveGround >= this.position.y - 0.6 || this.jumpOffset <= 0.02;

    // 跳跃与重力
    if (input.jump && this.jumpOffset <= 0.001) {
      this.jumpVel = 4.6;
    }
    if (this.jumpVel !== 0 || this.jumpOffset > 0) {
      this.jumpVel -= 14.5 * dt;
      this.jumpOffset += this.jumpVel * dt;
      if (this.jumpOffset <= 0) {
        this.jumpOffset = 0;
        this.jumpVel = 0;
      }
    }
    const targetY = effectiveGround + this.jumpOffset;
    // 相机平滑跟随高度（上坡顺滑、下坡不悬空）
    if (!Number.isFinite(this.camY)) this.camY = targetY + this.eyeHeight;
    this.camY = lerp(this.camY, targetY + this.eyeHeight, 1 - Math.exp(-16 * dt));
    // 防止掉出世界
    if (this.camY < -50) this.camY = targetY + this.eyeHeight;
    this.position.y = targetY;

    // 镜头视野
    if (Math.abs(this.camera.fov - this.targetFov) > 0.01) {
      this.camera.fov = lerp(this.camera.fov, this.targetFov, 1 - Math.exp(-10 * dt));
      this.camera.updateProjectionMatrix();
    }
    this.fov = this.camera.fov;

    // 头部轻微起伏
    const speed = Math.hypot(this.velocity.x, this.velocity.z);
    if (speed > 0.4 && this.jumpOffset <= 0.001) {
      this.bobPhase += dt * (input.sprint ? 11.5 : 8.6) * clamp(speed / 4.6, 0.4, 1.3);
    }
    const bob = Math.sin(this.bobPhase) * 0.035 * clamp(speed / 4.8, 0, 1.2);
    const bobSide = Math.cos(this.bobPhase * 0.5) * 0.012 * clamp(speed / 4.8, 0, 1.2);
    this.camera.position.set(nx + cosY * bobSide, this.camY + bob, nz - sinY * bobSide);
    this.camera.rotation.set(this.pitch, this.yaw, Math.sin(this.bobPhase * 0.5) * 0.003 * clamp(speed / 5, 0, 1));

    const reg = regionAt(nx, nz);
    return {
      x: nx,
      y: effectiveGround,
      z: nz,
      speed,
      inWater: wDepth > 0.12,
      waterDepth: wDepth,
      region: reg.id,
      distanceToWater: reg.distanceToWater,
    };
  }
}
