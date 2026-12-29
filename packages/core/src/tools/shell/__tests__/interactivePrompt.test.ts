import { describe, it, expect } from 'vitest';
import { looksLikeInputPrompt } from '../interactivePrompt.js';

describe('looksLikeInputPrompt (11-12 巡检 #21: npm create vite 在后台挂着等提问)', () => {
  it('认得常见提问', () => {
    expect(looksLikeInputPrompt('◆  Project name:\n│  vite-project\n└\n│  ● Vanilla\n↑/↓ to navigate • Enter: confirm')).toBe(true);
    expect(looksLikeInputPrompt('Need to install the following packages:\ncreate-vite@9\nOk to proceed? (y) ')).toBe(true);
    expect(looksLikeInputPrompt('Overwrite existing files? (y/N) ')).toBe(true);
    expect(looksLikeInputPrompt('? Project name: › my-app')).toBe(true);
  });
  it('普通日志不算', () => {
    expect(looksLikeInputPrompt('VITE v7 ready in 300 ms\n  ➜  Local:   http://localhost:5173/')).toBe(false);
    expect(looksLikeInputPrompt('added 120 packages in 9s')).toBe(false);
    expect(looksLikeInputPrompt('')).toBe(false);
  });
  it('早就答完滚上去的不算', () => {
    const old = 'Ok to proceed? (y) \n' + Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
    expect(looksLikeInputPrompt(old)).toBe(false);
  });
});
