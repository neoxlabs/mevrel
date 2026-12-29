/**
 * streamPacer —— 带惯性的匀速出字 (替代旧的「积压大就整段放出」)。
 */
import { describe, expect, test } from 'vitest';
import { pacerStep, type PacerState } from '../streamPacer';

function run(s: PacerState, target: number, streaming: boolean, frames: number, dt = 16.7) {
  const shownPerFrame: number[] = [];
  for (let i = 0; i < frames; i++) {
    const prev = s.shown;
    s = pacerStep(s, target, streaming, dt);
    shownPerFrame.push(s.shown - prev);
  }
  return { s, shownPerFrame };
}

describe('pacerStep', () => {
  test('突然来一大片 (800 字): 不瞬现, 速度在几帧内平滑提上去', () => {
    const { shownPerFrame } = run({ shown: 0, rate: 60 }, 800, true, 30);
    /* 第一帧只多走一点点, 不会一帧吐出一整段 (11-27 起速收紧到 80ms, 首帧 ~5.5 字) */
    expect(shownPerFrame[0]).toBeLessThan(8);
    /* 积压还大的前几帧单调加速; 之后积压见底会平滑减速 (11-27 滞后收到 0.15s 后, 30 帧内就吐完大半)。
     * 全程没有一帧跳 50 字以上, 相邻两帧速度差不超过 8 字 —— 是水流变急变缓, 不是一块块砸 */
    for (let i = 1; i < 6; i++) {
      expect(shownPerFrame[i]!).toBeGreaterThanOrEqual(shownPerFrame[i - 1]! - 1e-9);
    }
    for (let i = 1; i < shownPerFrame.length; i++) {
      expect(shownPerFrame[i]!).toBeLessThan(50);
      expect(Math.abs(shownPerFrame[i]! - shownPerFrame[i - 1]!)).toBeLessThan(8);
    }
  });

  test('流式中显示略落后于到达 (缓冲抖动), 不会一直卡住', () => {
    const { s } = run({ shown: 0, rate: 0 }, 100, true, 120);
    expect(s.shown).toBeGreaterThan(90);
    expect(s.shown).toBeLessThanOrEqual(100);
  });

  test('上游结束后按收尾速度平滑吐完, 最终追平', () => {
    const { s, shownPerFrame } = run({ shown: 100, rate: 100 }, 600, false, 90);
    expect(s.shown).toBe(600);
    expect(Math.max(...shownPerFrame)).toBeLessThan(45);
  });

  test('追平后不越界', () => {
    const s = pacerStep({ shown: 50, rate: 300 }, 50, true, 16);
    expect(s.shown).toBe(50);
  });
});
