/**
 * 11-28 晚 升级页「升级了什么」: 仓库地址认法 / 版本区间 / CHANGELOG 切段 / Releases 挑选 / 正文清洗; 假请求, 不出网。
 */
import { describe, it, expect } from 'vitest';
import { cleanLines, cliChangelog, inRange, parseChangelogMd, parseReleasesAtom, pickReleases, repoOf } from '../cliChangelog.js';

describe('releases.atom (API 限流时的退路)', () => {
  it('解 entry 的标题 / 时间 / HTML 正文', () => {
    const xml = '<feed><entry><updated>2026-11-27T01:00:00Z</updated><title>rust-v0.172.0</title><content type="html">&lt;ul&gt;&lt;li&gt;New &lt;code&gt;TUI&lt;/code&gt;&lt;/li&gt;&lt;li&gt;Faster&lt;/li&gt;&lt;/ul&gt;</content></entry><entry><title>rust-v0.144.5</title><content type="html">old</content></entry></feed>';
    expect(parseReleasesAtom(xml, '0.144.5', '0.172.0')).toEqual([{ version: '0.172.0', date: '2026-11-27', lines: ['New TUI', 'Faster'] }]);
  });
});

describe('repoOf', () => {
  it('认 npm 里几种写法, 没写的查表', () => {
    expect(repoOf('@openai/codex', { url: 'git+https://github.com/openai/codex.git' })).toBe('openai/codex');
    expect(repoOf('@anthropic-ai/claude-code', 'https://github.com/anthropics/claude-code')).toBe('anthropics/claude-code');
    expect(repoOf('opencode-ai', null)).toBe('sst/opencode');
    expect(repoOf('@tencent-ai/codebuddy-code', 'https://cnb.cool/codebuddy/codebuddy-code')).toBeNull();
  });
});

describe('版本区间与切段', () => {
  it('(现在, 新版]', () => {
    expect(inRange('2.1.330', '2.1.322', '2.1.332')).toBe(true);
    expect(inRange('2.1.322', '2.1.322', '2.1.332')).toBe(false);
    expect(inRange('2.1.333', '2.1.322', '2.1.332')).toBe(false);
  });
  it('CHANGELOG.md 按版本切, 新的在前', () => {
    const md = '# Changelog\n\n## 2.1.332\n\n- Fixed **login** loop\n- Added `--effort` flag\n\n## 2.1.330 - 2026-11-20\n\n- Faster startup\n\n## 2.1.322\n\n- old\n';
    const n = parseChangelogMd(md, '2.1.322', '2.1.332');
    expect(n.map((x) => x.version)).toEqual(['2.1.332', '2.1.330']);
    expect(n[0].lines).toEqual(['Fixed login loop', 'Added --effort flag']);
    expect(n[1].date).toBe('2026-11-20');
  });
  it('Releases: tag 带前缀也认, 草稿不要', () => {
    const n = pickReleases([
      { tag_name: 'rust-v0.172.0', body: "## What's Changed\n* New TUI by @x in https://github.com/o/r/pull/1\n\n**Full Changelog**: …", published_at: '2026-11-27T00:00:00Z' },
      { tag_name: 'rust-v0.171.0', draft: true, body: 'x' },
      { tag_name: 'rust-v0.144.5', body: 'old' },
    ], '0.144.5', '0.172.0');
    expect(n).toEqual([{ version: '0.172.0', date: '2026-11-27', lines: ['New TUI by @x in https://github.com/o/r/pull/1'] }]);
  });
  it('清洗: 去标题 / 图片 / 链接语法, 最多 n 行', () => {
    expect(cleanLines('### Fixes\n![img](x.png)\n- [Docs](http://a) updated\n\n1. one\n2. two', 2)).toEqual(['Docs updated', 'one']);
    expect(cleanLines('- 2ad500f Thanks @kimi-agent-bot! - Canceling requests now closes the connection.')).toEqual(['Canceling requests now closes the connection.']);
    expect(cleanLines('- [`2ad500f`](https://github.com/o/r/commit/2ad500f) Thanks [@kimi-agent-bot](https://github.com/kimi-agent-bot)! - Preserve token usage.')).toEqual(['Preserve token usage.']);
  });
});

describe('cliChangelog', () => {
  it('npm 拿仓库 → Releases 没有 → 读 CHANGELOG.md', async () => {
    const urls: string[] = [];
    const get = async (u: string) => {
      urls.push(u);
      if (u.includes('registry.npmjs.org')) return { ok: true, status: 200, text: async () => JSON.stringify({ repository: { url: 'git+https://github.com/MoonshotAI/kimi-code.git' } }) };
      if (u.includes('/releases')) return { ok: true, status: 200, text: async () => '[]' };
      if (u.includes('/main/CHANGELOG.md')) return { ok: true, status: 200, text: async () => '## 2.8.1\n- Fix\n## 2.1.1\n- old' };
      return { ok: false, status: 404, text: async () => '' };
    };
    const c = await cliChangelog('@moonshot-ai/kimi-code', '2.1.1', '2.8.1', get, 1);
    expect(c.repo).toBe('MoonshotAI/kimi-code');
    expect(c.notes).toEqual([{ version: '2.8.1', lines: ['Fix'] }]);
    expect(urls.some((u) => u.includes('api.github.com/repos/MoonshotAI/kimi-code/releases'))).toBe(true);
  });
});
