import { describe, it, expect, vi, beforeEach } from 'vitest';

let enabled = true;
let overrideAuthor = false;
vi.mock('@mevrel/platform/runtime/agentRuntimeConfig.js', () => ({
  isGitCoAuthorEnabled: () => enabled,
  isGitAuthorOverrideEnabled: () => enabled && overrideAuthor,
}));

const { withNeoxCoAuthor, getGitCoAuthorPromptSection, neoxAuthorArgs, NEOX_CO_AUTHOR_TRAILER, NEOX_COMMIT_AUTHOR } = await import('../gitCoAuthor.js');

describe('提交署名 Mevrel', () => {
  beforeEach(() => { enabled = true; overrideAuthor = false; });

  it('单行信息: 空一行再接 trailer (不空行 GitHub 不认)', () => {
    expect(withNeoxCoAuthor('fix: typo')).toBe(`fix: typo\n\n${NEOX_CO_AUTHOR_TRAILER}`);
  });

  it('已有 trailer 块: 接在块里, 不另起一段', () => {
    const msg = 'feat: x\n\nbody\n\nCo-Authored-By: Someone <a@b.c>';
    expect(withNeoxCoAuthor(msg)).toBe(`${msg}\n${NEOX_CO_AUTHOR_TRAILER}`);
  });

  it('已经带了就不重复加', () => {
    const msg = `fix: y\n\n${NEOX_CO_AUTHOR_TRAILER}`;
    expect(withNeoxCoAuthor(msg)).toBe(msg);
  });

  it('开关关着: 原样返回, prompt 段为空', () => {
    enabled = false;
    expect(withNeoxCoAuthor('fix: z')).toBe('fix: z');
    expect(getGitCoAuthorPromptSection()).toBe('');
  });

  it('开关开着: prompt 段里带完整 trailer', () => {
    expect(getGitCoAuthorPromptSection()).toContain(NEOX_CO_AUTHOR_TRAILER);
  });

  it('默认: 不带 --author, prompt 也明确叫模型别改 author', () => {
    expect(neoxAuthorArgs()).toEqual([]);
    const p = getGitCoAuthorPromptSection();
    expect(p).not.toContain(`--author="${NEOX_COMMIT_AUTHOR}"`);
    expect(p).toContain('never pass --author');
  });

  it('显式打开 overrideAuthor: git commit 带 --author=Mevrel <github@mevrel.com>, prompt 也教模型用', () => {
    overrideAuthor = true;
    expect(neoxAuthorArgs()).toEqual([`--author=${NEOX_COMMIT_AUTHOR}`]);
    expect(NEOX_COMMIT_AUTHOR).toBe('Mevrel <github@mevrel.com>');
    expect(getGitCoAuthorPromptSection()).toContain(`--author="${NEOX_COMMIT_AUTHOR}"`);
  });

  it('署名总开关关着: 即使 overrideAuthor 也不带 --author', () => {
    enabled = false;
    overrideAuthor = true;
    expect(neoxAuthorArgs()).toEqual([]);
  });
});
