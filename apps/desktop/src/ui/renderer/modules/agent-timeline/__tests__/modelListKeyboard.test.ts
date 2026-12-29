import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const strip = (s: string) => s
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, (m) => '\n'.repeat((m.match(/\n/g) ?? []).length))
  .replace(/\/\*[\s\S]*?\*\//g, (m) => '\n'.repeat((m.match(/\n/g) ?? []).length))
  .replace(/^\s*\/\/.*$/gm, '');
const MENU = strip(readFileSync(join(__dirname, '..', 'CodexModelMenu.tsx'), 'utf8'));
const COMPOSER = strip(readFileSync(join(__dirname, '..', 'TimelineComposer.tsx'), 'utf8'));

describe('模型清单的键盘选择', () => {
  it('Code 的模型选择器用的就是 CodexModelMenu (路径自检)', () => {
    expect(COMPOSER).toContain('<CodexModelMenu');
    expect(MENU).toContain('export const CodexModelMenu');
  });

  it('每个模型行是真按钮, Tab 能到 (不是 tabIndex=-1 的 div)', () => {
    expect(MENU).toMatch(/<button key=\{m\.id\} type="button" role="menuitemradio"/);
    expect(MENU).not.toMatch(/role="option"[^>]*tabIndex=\{-1\}/);
  });

  it('↑↓ 在行之间走 (滑杆自己处理左右键, 不抢)', () => {
    expect(MENU).toMatch(/e\.key !== 'ArrowDown' && e\.key !== 'ArrowUp'/);
    expect(MENU).toMatch(/closest\('\[role="slider"\]'\)\) return/);
    expect(MENU).toMatch(/rows\[e\.key === 'ArrowDown' \? \(i \+ 1\) % rows\.length/);
  });

  it('←/→ 进出二级「选择模型」, 方向跟着二级弹在哪边', () => {
    expect(MENU).toMatch(/subOnLeft \? 'ArrowLeft' : 'ArrowRight'/);
    expect(MENU).toMatch(/setSub\(true\)/);
  });

  it('Esc 先收二级, 再关主菜单', () => {
    expect(MENU).toMatch(/if \(sub\) setSub\(false\); else onClose\(\);/);
  });
});
