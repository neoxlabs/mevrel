/** 两指滑前进后退 (11-29 清单 9.4): 累计 / 方向 / 一次手势只触发一次 / 竖着滚不算 */
import { describe, it, expect } from 'vitest';
import { swipeStep, SWIPE_FIRE, type SwipeState } from '../useSwipeNav';

const run = (steps: Array<[number, number, number]>) => {
  let s: SwipeState = { acc: 0, last: 0, fired: false };
  const fires: string[] = [];
  for (const [dx, dy, t] of steps) { const r = swipeStep(s, dx, dy, t); s = r.s; if (r.fire) fires.push(r.fire); }
  return fires;
};

describe('swipeStep', () => {
  it('两指往右扫 = 后退, 往左 = 前进', () => {
    expect(run([[-60, 0, 1000], [-60, 2, 1016], [-60, 0, 1032]])).toEqual(['back']);
    expect(run([[60, 0, 1000], [60, 0, 1016], [60, 0, 1032]])).toEqual(['forward']);
  });
  it('一次手势只触发一次; 停一下再滑又能触发', () => {
    const many = Array.from({ length: 20 }, (_, i) => [-40, 0, 1000 + i * 16] as [number, number, number]);
    expect(run(many)).toEqual(['back']);
    expect(run([...many, ...many.map(([a, b, t]) => [a, b, t + 1000] as [number, number, number])])).toEqual(['back', 'back']);
  });
  it('竖着滚 / 斜着滚不算; 断开太久重新累计', () => {
    expect(run([[-60, -80, 1000], [-60, -80, 1016], [-60, -80, 1032]])).toEqual([]);
    expect(run([[-(SWIPE_FIRE - 10), 0, 1000], [-20, 0, 1500]])).toEqual([]);
  });
});
