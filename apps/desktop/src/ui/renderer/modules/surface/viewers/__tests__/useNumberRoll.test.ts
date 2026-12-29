import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { easeOutCubic, prefersReducedMotion, rollAt, RollingNumber, ROLL_MS, startRoll } from '../useNumberRoll';

/** 假时钟: 手动推进帧 */
function fakeClock() {
  let t = 1000;
  let next = 1;
  const queue = new Map<number, (now: number) => void>();
  return {
    clock: {
      raf: (cb: (now: number) => void) => { const id = next++; queue.set(id, cb); return id; },
      caf: (id: number) => { queue.delete(id); },
      now: () => t,
    },
    frame(ms: number) {
      t += ms;
      const cbs = [...queue.values()];
      queue.clear();
      cbs.forEach((cb) => cb(t));
    },
    pending: () => queue.size,
  };
}

describe('数字滚动 (I-13)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('ease-out: 两端精确, 前半段走得比线性快, 单调不回弹', () => {
    expect(easeOutCubic(0)).toBe(0);
    expect(easeOutCubic(1)).toBe(1);
    expect(easeOutCubic(0.5)).toBeGreaterThan(0.5);
    let prev = -1;
    for (let i = 0; i <= 20; i++) {
      const v = easeOutCubic(i / 20);
      expect(v).toBeGreaterThanOrEqual(prev);
      expect(v).toBeLessThanOrEqual(1);
      prev = v;
    }
  });

  it('rollAt: 到点 / 超时精确落在目标值, 往下滚也行', () => {
    expect(rollAt(0, 100, 0)).toBe(0);
    expect(rollAt(0, 100, ROLL_MS)).toBe(100);
    expect(rollAt(0, 100, ROLL_MS * 3)).toBe(100);
    const mid = rollAt(80, 20, ROLL_MS / 2);
    expect(mid).toBeLessThan(80);
    expect(mid).toBeGreaterThan(20);
    expect(rollAt(5, 9, 10, 0)).toBe(9);
  });

  it('startRoll: 按帧往目标靠, 最后一帧正好是目标, 然后不再要帧', () => {
    const f = fakeClock();
    const seen: number[] = [];
    startRoll(0, 1000, (v) => seen.push(v), ROLL_MS, f.clock);
    for (let i = 0; i < 40 && f.pending(); i++) f.frame(16);
    expect(seen.length).toBeGreaterThan(10);
    expect(seen[seen.length - 1]).toBe(1000);
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeGreaterThanOrEqual(seen[i - 1]);
    expect(f.pending()).toBe(0);
  });

  it('startRoll: 取消后不再回调; 起止相同 / 没有时钟直接给终值', () => {
    const f = fakeClock();
    const seen: number[] = [];
    const cancel = startRoll(0, 50, (v) => seen.push(v), ROLL_MS, f.clock);
    f.frame(16);
    cancel();
    f.frame(16);
    expect(seen).toHaveLength(1);
    expect(f.pending()).toBe(0);

    const direct: number[] = [];
    startRoll(7, 7, (v) => direct.push(v), ROLL_MS, f.clock);
    startRoll(0, 42, (v) => direct.push(v), ROLL_MS, null);
    expect(direct).toEqual([7, 42]);
  });

  it('减少动效: data-motion=off 或系统减弱动态效果都算; 都没有才动', () => {
    let attr: string | null = 'off';
    let media = false;
    vi.stubGlobal('document', { documentElement: { getAttribute: () => attr } });
    vi.stubGlobal('window', { matchMedia: () => ({ matches: media }) });
    expect(prefersReducedMotion()).toBe(true);
    attr = 'silk';
    expect(prefersReducedMotion()).toBe(false);
    media = true;
    expect(prefersReducedMotion()).toBe(true);
  });

  it('RollingNumber: 服务端 / 无窗口时直接给真值, null 显示占位', () => {
    expect(renderToStaticMarkup(React.createElement(RollingNumber, { value: 63.4, format: (n: number) => String(Math.round(n)) }))).toBe('63');
    expect(renderToStaticMarkup(React.createElement(RollingNumber, { value: null, format: String }))).toBe('—');
  });
});
