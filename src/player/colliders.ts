/** 空间哈希网格中的圆形碰撞体（树干、岩石、枯木等） */
export interface CircleCollider {
  x: number;
  z: number;
  r: number;
}

export class ColliderGrid {
  private cell = 8;
  private map = new Map<number, CircleCollider[]>();
  /** 供调试或其它系统读取 */
  count = 0;

  private key(cx: number, cz: number): number {
    return (cx + 2048) * 4096 + (cz + 2048);
  }

  addCircle(x: number, z: number, r: number): CircleCollider {
    const c: CircleCollider = { x, z, r };
    const minX = Math.floor((x - r) / this.cell);
    const maxX = Math.floor((x + r) / this.cell);
    const minZ = Math.floor((z - r) / this.cell);
    const maxZ = Math.floor((z + r) / this.cell);
    for (let cz = minZ; cz <= maxZ; cz++) {
      for (let cx = minX; cx <= maxX; cx++) {
        const k = this.key(cx, cz);
        let arr = this.map.get(k);
        if (!arr) {
          arr = [];
          this.map.set(k, arr);
        }
        arr.push(c);
      }
    }
    this.count++;
    return c;
  }

  /** 以多个圆近似一条线段碰撞体（倒木、岩壁） */
  addCapsule(x0: number, z0: number, x1: number, z1: number, r: number, step = 1.1) {
    const dist = Math.hypot(x1 - x0, z1 - z0);
    const n = Math.max(1, Math.ceil(dist / step));
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      this.addCircle(x0 + (x1 - x0) * t, z0 + (z1 - z0) * t, r);
    }
  }

  /**
   * 将 (x,z) 处的半径 radius 圆从所有重叠碰撞体中推出。
   * 返回修正后的坐标与是否发生碰撞。
   */
  resolve(x: number, z: number, radius: number, out = { x: 0, z: 0, hit: false }): { x: number; z: number; hit: boolean } {
    let px = x;
    let pz = z;
    let hit = false;
    const minX = Math.floor((x - radius - 3) / this.cell);
    const maxX = Math.floor((x + radius + 3) / this.cell);
    const minZ = Math.floor((z - radius - 3) / this.cell);
    const maxZ = Math.floor((z + radius + 3) / this.cell);
    // 两轮迭代处理夹角处
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      for (let cz = minZ; cz <= maxZ; cz++) {
        for (let cx = minX; cx <= maxX; cx++) {
          const arr = this.map.get(this.key(cx, cz));
          if (!arr) continue;
          for (let i = 0; i < arr.length; i++) {
            const c = arr[i];
            const dx = px - c.x;
            const dz = pz - c.z;
            const rr = c.r + radius;
            const d2 = dx * dx + dz * dz;
            if (d2 < rr * rr) {
              const d = Math.sqrt(d2) || 0.0001;
              const push = (rr - d) / d;
              px += dx * push;
              pz += dz * push;
              moved = true;
              hit = true;
            }
          }
        }
      }
      if (!moved) break;
    }
    out.x = px;
    out.z = pz;
    out.hit = hit;
    return out;
  }

  /** 检查某点是否与任一碰撞体冲突（用于植被摆放） */
  blocked(x: number, z: number, radius: number): boolean {
    const minX = Math.floor((x - radius) / this.cell);
    const maxX = Math.floor((x + radius) / this.cell);
    const minZ = Math.floor((z - radius) / this.cell);
    const maxZ = Math.floor((z + radius) / this.cell);
    for (let cz = minZ; cz <= maxZ; cz++) {
      for (let cx = minX; cx <= maxX; cx++) {
        const arr = this.map.get(this.key(cx, cz));
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const c = arr[i];
          const rr = c.r + radius;
          const dx = x - c.x;
          const dz = z - c.z;
          if (dx * dx + dz * dz < rr * rr) return true;
        }
      }
    }
    return false;
  }
}
