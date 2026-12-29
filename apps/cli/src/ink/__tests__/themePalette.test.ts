import { describe, it, expect, afterEach } from 'vitest';
import chalk from 'chalk';
import { NeoxTheme, getBgMode, logoColorAt, paint, setBgMode, setTheme } from '../theme.js';

describe('CLI 配色对齐桌面 (K-05 / L-04)', () => {
  const mode = getBgMode();
  const level = chalk.level;
  afterEach(() => { setBgMode(mode); setTheme('clay'); chalk.level = level; });

  it('暗终端 = 黑玻璃: 中性银白强调色, 银色标志, 不再是暖色夜陶', () => {
    chalk.level = 3;
    setTheme('clay');
    setBgMode('dark');
    expect(NeoxTheme.brand.blue).toBe('#D6D6D6');
    expect(NeoxTheme.logoGradient[0]).toBe('#F2F2F2');
    expect(logoColorAt(0)).toBe('#F2F2F2');
    expect(NeoxTheme.code).not.toBe('#DDA886');
  });

  it('亮终端 = 浅陶: 钴蓝强调色, 陶土标志, 陶土色行内代码', () => {
    chalk.level = 3;
    setTheme('clay');
    setBgMode('light');
    expect(NeoxTheme.brand.blue).toBe('#2F6BFF');
    expect(NeoxTheme.logoGradient[0]).toBe('#EBC9AE');
    expect(NeoxTheme.code).toBe('#9A5B3A');
  });

  it('paint 认 hex 和 16 色名字, 没颜色就原样', () => {
    chalk.level = 1;
    expect(paint('gray')('x')).toContain('x');
    expect(paint('gray')('x')).not.toBe('x');
    expect(paint(undefined)('x')).toBe('x');
    expect(paint('not-a-color')('x')).toBe('x');
  });
});
