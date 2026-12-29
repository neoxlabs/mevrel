import { describe, it, expect } from 'vitest';
import { bar, fmtTokensCli, spark } from '../agents-cmd.js';

const strip = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, '');

describe('neox agents 的小图 (K-02 / K-03)', () => {
  it('额度条: 按比例填, 没数据全空', () => {
    expect(strip(bar(50, 10))).toBe('▰▰▰▰▰▱▱▱▱▱  50%');
    expect(strip(bar(null, 4))).toBe('▱▱▱▱');
  });
  it('按天小柱: 0 是点, 最大是满格', () => {
    expect(strip(spark([0, 1, 8]))).toBe('·▁█');
  });
  it('tokens 缩写', () => {
    expect(['5.6万', '56.0K']).toContain(fmtTokensCli(56_000));
    expect(fmtTokensCli(null)).toBe('—');
  });
});
