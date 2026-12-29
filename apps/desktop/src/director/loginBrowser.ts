
import { execFile, spawn } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type LoginBrowserOption = {
  id: string;
  label: string;
  /** 副行: 资料里登着的邮箱 / 「不带任何已登录的账号」 */
  sub?: string;
  group: 'private' | 'default' | 'browser' | 'copy';
};

type Chromium = { key: string; name: string; mac: string; win: string[]; macData: string; winData: string; privFlag: string; privZh: string; privEn: string };

const CHROMIUM: Chromium[] = [
  { key: 'chrome', name: 'Chrome', mac: 'Google Chrome', win: ['Google\\Chrome\\Application\\chrome.exe'], macData: 'Google/Chrome', winData: 'Google\\Chrome\\User Data', privFlag: '--incognito', privZh: '无痕窗口', privEn: 'Incognito window' },
  { key: 'edge', name: 'Edge', mac: 'Microsoft Edge', win: ['Microsoft\\Edge\\Application\\msedge.exe'], macData: 'Microsoft Edge', winData: 'Microsoft\\Edge\\User Data', privFlag: '--inprivate', privZh: 'InPrivate 窗口', privEn: 'InPrivate window' },
  { key: 'brave', name: 'Brave', mac: 'Brave Browser', win: ['BraveSoftware\\Brave-Browser\\Application\\brave.exe'], macData: 'BraveSoftware/Brave-Browser', winData: 'BraveSoftware\\Brave-Browser\\User Data', privFlag: '--incognito', privZh: '无痕窗口', privEn: 'Private window' },
  { key: 'chromium', name: 'Chromium', mac: 'Chromium', win: [], macData: 'Chromium', winData: 'Chromium\\User Data', privFlag: '--incognito', privZh: '无痕窗口', privEn: 'Incognito window' },
];

type Env = { platform: NodeJS.Platform; home: string; exists: (p: string) => boolean; read: (p: string) => string; env: NodeJS.ProcessEnv };
const realEnv = (): Env => ({ platform: process.platform, home: os.homedir(), exists: fs.existsSync, read: (p) => fs.readFileSync(p, 'utf8'), env: process.env });

function macApp(e: Env, app: string): string | null {
  for (const p of [path.join('/Applications', `${app}.app`), path.join(e.home, 'Applications', `${app}.app`)]) if (e.exists(p)) return p;
  return null;
}

function winExe(e: Env, rels: string[]): string | null {
  const roots = [e.env.PROGRAMFILES, e.env['PROGRAMFILES(X86)'], e.env.LOCALAPPDATA].filter(Boolean) as string[];
  for (const r of roots) for (const rel of rels) { const p = path.win32.join(r, rel); if (e.exists(p)) return p; }
  return null;
}

function installed(e: Env, b: Chromium): boolean {
  return e.platform === 'darwin' ? !!macApp(e, b.mac) : e.platform === 'win32' ? !!winExe(e, b.win) : false;
}

function dataDir(e: Env, b: Chromium): string {
  return e.platform === 'win32'
    ? path.win32.join(e.env.LOCALAPPDATA ?? path.win32.join(e.home, 'AppData', 'Local'), b.winData)
    : path.join(e.home, 'Library', 'Application Support', b.macData);
}

/** Local State 里的全部用户资料 (目录名 · 名字 · 登着的谷歌账号) */
export function chromiumProfiles(b: Pick<Chromium, 'key'>, e: Env = realEnv()): Array<{ dir: string; name: string; email: string }> {
  const def = CHROMIUM.find((x) => x.key === b.key);
  if (!def) return [];
  try {
    const st = JSON.parse(e.read(path.join(dataDir(e, def), 'Local State')));
    const cache: Record<string, { name?: string; user_name?: string }> = st?.profile?.info_cache ?? {};
    const order: string[] = Array.isArray(st?.profile?.profiles_order) ? st.profile.profiles_order : Object.keys(cache);
    return order.filter((d) => cache[d]).map((d) => ({ dir: d, name: cache[d].name || d, email: cache[d].user_name || '' }));
  } catch {
    return [];
  }
}

/** 全部选项: 隐私窗口 (推荐, 排最前) → 系统默认 → 各浏览器的用户资料 → 复制链接 */
export function listLoginBrowsers(zh = true, e: Env = realEnv()): LoginBrowserOption[] {
  const privs: LoginBrowserOption[] = [];
  const rest: LoginBrowserOption[] = [{ id: 'system', label: zh ? '系统默认浏览器' : 'System default browser', sub: zh ? '带着你平时登录的账号' : 'Carries your usual signed-in accounts', group: 'default' }];
  for (const b of CHROMIUM) {
    if (!installed(e, b)) continue;
    privs.push({ id: `${b.key}:private`, label: `${b.name} ${zh ? b.privZh : b.privEn}`, sub: zh ? '不带任何已登录的账号' : 'No signed-in accounts', group: 'private' });
    const profiles = chromiumProfiles(b, e);
    if (profiles.length <= 1) rest.push({ id: `${b.key}:${profiles[0]?.dir ?? 'Default'}`, label: b.name, sub: profiles[0]?.email || undefined, group: 'browser' });
    else for (const p of profiles) rest.push({ id: `${b.key}:${p.dir}`, label: `${b.name} · ${p.name}`, sub: p.email || undefined, group: 'browser' });
  }
  if (e.platform === 'darwin') {
    if (macApp(e, 'Firefox')) {
      privs.push({ id: 'firefox:private', label: zh ? 'Firefox 隐私窗口' : 'Firefox private window', sub: zh ? '不带任何已登录的账号' : 'No signed-in accounts', group: 'private' });
      rest.push({ id: 'firefox', label: 'Firefox', group: 'browser' });
    }
    if (macApp(e, 'Arc')) rest.push({ id: 'arc', label: 'Arc', group: 'browser' });
    if (e.exists('/Applications/Safari.app')) rest.push({ id: 'safari', label: 'Safari', group: 'browser' });
  }
  rest.push({ id: 'copy', label: zh ? '复制授权链接' : 'Copy sign-in link', sub: zh ? '自己粘到任意浏览器' : 'Paste it into any browser', group: 'copy' });
  return [...privs, ...rest];
}

/** 默认: 第一个隐私窗口; 一个都没有就让用户复制链接 (不拿日常浏览器去授权) */
export function defaultLoginBrowser(e: Env = realEnv()): string {
  return listLoginBrowsers(true, e).find((o) => o.group === 'private')?.id ?? 'copy';
}

/** 记下的选择还在不在 (浏览器卸了 / 资料删了 → 退回默认) */
export function resolveLoginBrowser(saved: string | undefined, e: Env = realEnv()): string {
  if (saved && listLoginBrowsers(true, e).some((o) => o.id === saved)) return saved;
  return defaultLoginBrowser(e);
}

export type OpenPlan = { file: string; args: string[] } | { copy: true } | { system: true };

/** 只收 http(s) / socks 主机:端口, 不带账号密码 (Chromium 的 --proxy-server 不认 user:pass@) */
const safeProxy = (p?: string | null): string | null => (p && /^(https?|socks[45]):\/\/[a-z0-9._:[\]-]+$/i.test(p) ? p : null);

/**
 * 选项 id → 怎么开。认不出的 id 一律当系统默认, 绝不把外来字符串拼进参数。
 *   proxy: 授权页也走这个账号的出口 (只有新起的 Chromium 实例认, 所以只给隐私窗口 —— 它用一次性资料目录, 一定是新实例)。
 *   profileDir: 隐私窗口的一次性资料目录。
 */
export function openPlan(id: string, url: string, opts: { proxy?: string | null; profileDir?: string } = {}, e: Env = realEnv()): OpenPlan {
  if (id === 'copy') return { copy: true };
  const mac = e.platform === 'darwin';
  if (mac && id === 'safari') return { file: 'open', args: ['-a', 'Safari', url] };
  if (mac && id === 'arc') return { file: 'open', args: ['-a', 'Arc', url] };
  if (mac && id === 'firefox') return { file: 'open', args: ['-a', 'Firefox', url] };
  if (mac && id === 'firefox:private') return { file: 'open', args: ['-na', 'Firefox', '--args', '-private-window', url] };
  const [key, rest] = id.split(':');
  const b = CHROMIUM.find((x) => x.key === key);
  if (b && rest && installed(e, b)) {
    let flags: string[] | null = null;
    if (rest === 'private') {
      const proxy = safeProxy(opts.proxy);
      flags = [b.privFlag, ...(opts.profileDir ? [`--user-data-dir=${opts.profileDir}`, '--no-first-run', '--no-default-browser-check'] : []), ...(proxy ? [`--proxy-server=${proxy}`] : [])];
    } else if (chromiumProfiles(b, e).some((p) => p.dir === rest)) {
      flags = [`--profile-directory=${rest}`];
    }
    if (flags) {
      if (mac) return { file: 'open', args: ['-na', b.mac, '--args', ...flags, url] };
      const exe = winExe(e, b.win);
      if (exe) return { file: exe, args: [...flags, url] };
    }
  }
  return { system: true };
}

/** 一次性资料目录 (隐私窗口用): 登录完删掉 */
export function oneTimeProfileDir(): string {
  return path.join(os.tmpdir(), `neox-login-${crypto.randomBytes(6).toString('hex')}`);
}

/**
 * 按选择打开。返回 'copy' = 用户选了自己复制 (界面给链接); 'system' 时由调用方用系统默认打开 (Electron shell.openExternal)。
 */
export function openLoginUrl(id: string, url: string, opts: { proxy?: string | null; profileDir?: string } = {}): Promise<'opened' | 'copy' | 'system' | 'failed'> {
  const plan = openPlan(id, url, opts);
  if ('copy' in plan) return Promise.resolve('copy');
  if ('system' in plan) return Promise.resolve('system');
  return new Promise((resolve) => {
    if (process.platform === 'win32') {
      try {
        const cp = spawn(plan.file, plan.args, { detached: true, stdio: 'ignore' });
        cp.on('error', () => resolve('failed'));
        cp.unref();
        setTimeout(() => resolve('opened'), 300);
      } catch { resolve('failed'); }
      return;
    }
    execFile(plan.file, plan.args, { timeout: 8000 }, (err) => resolve(err ? 'failed' : 'opened'));
  });
}
