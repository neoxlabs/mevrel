import { describe, expect, test } from 'vitest';
import { surfaceFitsBeside } from '../useSurfaceAutoFloat';

describe('窄窗口画布放不下就先不显示 (10-21)', () => {
  test('侧栏开着: 宽度 < 轨 56 + 外边距 8 + 侧栏 + 480 + 320 就不显示', () => {
    expect(surfaceFitsBeside(960, null, false)).toBe(false);
    // 12-04: 1100 原来判成放得下, 画布伸出窗口 36px
    expect(surfaceFitsBeside(1100, null, false)).toBe(false);
    expect(surfaceFitsBeside(1144, null, false)).toBe(true); // 64 + 280 + 480 + 320
    expect(surfaceFitsBeside(1250, 400, false)).toBe(false); // 拖宽过的侧栏也算进去
  });
  test('侧栏收起: 轨 64 + 外边距 8 + 480 + 320 = 872 起才能并排', () => {
    expect(surfaceFitsBeside(871, null, true)).toBe(false);
    expect(surfaceFitsBeside(872, null, true)).toBe(true);
  });
});
