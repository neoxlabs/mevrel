import { isNewer } from './cliUpdate.js';

export type ReleaseNote = { version: string; date?: string; lines: string[] };
export type Changelog = { repo: string | null; url: string | null; notes: ReleaseNote[] };

/** npm 没写仓库的几家 */
const REPO_OF: Record<string, string> = { 'opencode-ai': 'sst/opencode' };

export function repoOf(pkg: string, repository: unknown): string | null {
  if (REPO_OF[pkg]) return REPO_OF[pkg];
  const raw = typeof repository === 'string' ? repository : repository && typeof repository === 'object' ? String((repository as { url?: unknown }).url ?? '') : '';
  const m = /github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?].*)?$/i.exec(raw);
  return m ? `${m[1]}/${m[2]}` : null;
}

const VER = /(\d+\.\d+\.\d+(?:-[\w.]+)?)/;
/** 版本在 (from, to] 之间 */
export function inRange(v: string, from: string, to: string): boolean {
  return isNewer(v, from) && !isNewer(v, to);
}

/** 一段正文 → 最多 n 行要点: 去掉 markdown 标题 / 图片 / 链接语法 / 空行, 列表符号统一去掉 */
export function cleanLines(body: string, n = 12): string[] {
  const out: string[] = [];
  for (const raw of body.split(/\r?\n/)) {
    let l = raw.trim();
    if (!l || /^#{1,6}\s/.test(l) || /^!\[/.test(l) || /^<!--/.test(l) || /^-{3,}$/.test(l)) continue;
    l = l.replace(/^[-*+]\s+/, '').replace(/^\d+[.)]\s+/, '')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`([^`]+)`/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1')
      /* changesets 的「[`2ad500f`](…) Thanks @bot! - 」前缀 (Kimi Code 的 Releases): 链接 / 反引号去掉之后再剥 */
      .replace(/^(?:[0-9a-f]{7,40}\s*:?\s+)?(?:Thanks\s+@[\w-]+!\s*-\s*)?/i, '')
      .trim();
    if (!l || /^(full changelog|what's changed|new contributors)/i.test(l)) continue;
    out.push(l.length > 160 ? `${l.slice(0, 159)}…` : l);
    if (out.length >= n) break;
  }
  return out;
}

/** CHANGELOG.md → 每个版本一段 (纯函数) */
export function parseChangelogMd(md: string, from: string, to: string, max = 5): ReleaseNote[] {
  const out: ReleaseNote[] = [];
  const parts = md.split(/\n(?=#{1,3}\s)/);
  for (const p of parts) {
    const head = p.split('\n', 1)[0];
    if (!/^#{1,3}\s/.test(head)) continue;
    const v = VER.exec(head)?.[1];
    if (!v || !inRange(v, from, to)) continue;
    const date = /(\d{4}-\d{2}-\d{2})/.exec(head)?.[1];
    out.push({ version: v, ...(date ? { date } : {}), lines: cleanLines(p.slice(head.length)) });
    if (out.length >= max) break;
  }
  return out.sort((a, b) => (isNewer(a.version, b.version) ? -1 : 1));
}

/** GitHub Releases → 区间里的几个 (纯函数) */
export function pickReleases(list: Array<{ tag_name?: string; name?: string; body?: string; published_at?: string; draft?: boolean; prerelease?: boolean }>, from: string, to: string, max = 5): ReleaseNote[] {
  const out: ReleaseNote[] = [];
  for (const r of list) {
    if (r.draft) continue;
    const v = VER.exec(r.tag_name ?? '')?.[1] ?? VER.exec(r.name ?? '')?.[1];
    if (!v || !inRange(v, from, to)) continue;
    out.push({ version: v, ...(r.published_at ? { date: r.published_at.slice(0, 10) } : {}), lines: cleanLines(r.body ?? '') });
  }
  return out.sort((a, b) => (isNewer(a.version, b.version) ? -1 : 1)).slice(0, max);
}

/** github.com/<o>/<r>/releases.atom (不走 API, 不吃 60 次 / 小时的限流) → 区间里的几个 (纯函数) */
export function parseReleasesAtom(xml: string, from: string, to: string, max = 5): ReleaseNote[] {
  const dec = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const list = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)].map((m) => {
    const e = m[1];
    const title = /<title>([\s\S]*?)<\/title>/.exec(e)?.[1] ?? '';
    const updated = /<updated>([\s\S]*?)<\/updated>/.exec(e)?.[1] ?? '';
    const html = dec(/<content[^>]*>([\s\S]*?)<\/content>/.exec(e)?.[1] ?? '');
    const body = dec(html.replace(/<li[^>]*>/g, '\n- ').replace(/<\/(p|li|h\d|div)>|<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, ''));
    return { tag_name: title, body, published_at: updated };
  });
  return pickReleases(list, from, to, max);
}

type Get = (url: string) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;
const cache = new Map<string, { at: number; v: Changelog }>();

export async function cliChangelog(pkg: string, from: string, to: string, get: Get = (u) => fetch(u, { headers: { accept: 'application/json', 'user-agent': 'neox-agent-hub' }, signal: AbortSignal.timeout(8000) }) as never, now = Date.now()): Promise<Changelog> {
  const key = `${pkg}@${from}..${to}`;
  const c = cache.get(key);
  /* 取到了记 6 小时; 没取到 (限流 / 断网) 只记 10 分钟, 别一次失败挂一整天 */
  if (c && now - c.at < (c.v.notes.length ? 6 * 3_600_000 : 10 * 60_000)) return c.v;
  let repo: string | null = REPO_OF[pkg] ?? null;
  if (!repo) {
    try {
      const r = await get(`https://registry.npmjs.org/${pkg.replace('/', '%2F')}/latest`);
      if (r.ok) { const j = JSON.parse(await r.text()); repo = repoOf(pkg, j?.repository ?? j?.homepage); }
    } catch { /* 拿不到仓库就空着 */ }
  }
  let notes: ReleaseNote[] = [];
  if (repo) {
    try {
      const r = await get(`https://api.github.com/repos/${repo}/releases?per_page=40`);
      if (r.ok) notes = pickReleases(JSON.parse(await r.text()), from, to);
    } catch { /* 限流 / 断网 */ }
    /* API 限流 (没登录 60 次 / 小时) 或没取到: 走 releases.atom */
    if (!notes.length) {
      try {
        const r = await get(`https://github.com/${repo}/releases.atom`);
        if (r.ok) notes = parseReleasesAtom(await r.text(), from, to);
      } catch { /* 断网 */ }
    }
    if (!notes.length) {
      for (const branch of ['main', 'master']) {
        try {
          const r = await get(`https://raw.githubusercontent.com/${repo}/${branch}/CHANGELOG.md`);
          if (r.ok) { notes = parseChangelogMd(await r.text(), from, to); break; }
        } catch { /* 下一个分支 */ }
      }
    }
  }
  const v: Changelog = { repo, url: repo ? `https://github.com/${repo}/releases` : null, notes };
  cache.set(key, { at: now, v });
  return v;
}
