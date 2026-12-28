import { fbm } from '../core/noise';
import { river, type BiomeId } from '../world/config';
import { terrainSurfaceAt } from '../world/heightfield';

/** 脚步 / 地表音效使用的地面类型 */
export type GroundType = 'grass' | 'tallgrass' | 'wetgrass' | 'dirt' | 'stone' | 'water';

export interface GroundSample {
  type: GroundType;
  /** 水深（仅水面有意义） */
  depth: number;
  /** 0..1 湿度（地形湿润度与天气湿度取较大值） */
  wet: number;
  rock: number;
  dirt: number;
  grass: number;
}

/**
 * 根据地形材质权重、区域与天气湿度判断脚下地表类型。
 * 只在每一步触发时调用（每秒 2~3 次），允许少量对象分配。
 */
export function classifyGround(
  x: number,
  z: number,
  inWater: boolean,
  waterDepth: number,
  region: BiomeId,
  weatherWetness: number,
): GroundSample {
  const s = terrainSurfaceAt(x, z);
  const wet = Math.max(s.wet, weatherWetness);
  let type: GroundType;
  if (inWater && waterDepth > 0.08) {
    type = 'water';
  } else if (s.rock > 0.42 || (region === 'valley' && s.rock > 0.26 && s.dirt < 0.36)) {
    type = 'stone';
  } else if (wet > 0.62 && s.grass > 0.25) {
    // 雨天或近水湿润的草地
    type = 'wetgrass';
  } else {
    const tallNoise = fbm(x * 0.085 + 3.1, z * 0.085 - 1.7, 2, 411);
    const tallRegion = region === 'jungle' || region === 'deep';
    const isTall =
      s.grass > 0.2 &&
      ((tallRegion && tallNoise > 0.42) ||
        (region === 'meadow' && tallNoise > 0.58) ||
        (region !== 'meadow' && !tallRegion && region !== 'ancient' && tallNoise > 0.62));
    const rq = river.query(x, z);
    const nearWater = rq.dist < rq.halfWidth * 1.05 + 4.0;
    if (isTall) {
      type = 'tallgrass';
    } else if (s.dirt > 0.44 || (region === 'ancient' && s.dirt > 0.3)) {
      type = 'dirt';
    } else if (wet > 0.5 || (nearWater && s.wet > 0.28) || (s.sand > 0.55 && s.wet > 0.4) || (region === 'falls' && s.wet > 0.3)) {
      type = 'wetgrass';
    } else {
      type = 'grass';
    }
  }
  return { type, depth: waterDepth, wet, rock: s.rock, dirt: s.dirt, grass: s.grass };
}
