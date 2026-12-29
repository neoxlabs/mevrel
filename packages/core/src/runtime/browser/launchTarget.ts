
const FRESH_MS = 15_000;
let pending: { url: string; at: number } | null = null;

/** 导航 / 打开网页前记下目标地址; 启动时取走 (只认最近一次)。 */
export function noteLaunchTarget(url: string | undefined, now = Date.now()): void {
  const u = url?.trim();
  pending = u ? { url: u, at: now } : null;
}

export function takeLaunchTarget(now = Date.now()): string | null {
  const p = pending;
  pending = null;
  return p && now - p.at <= FRESH_MS ? p.url : null;
}

export function isLocalOnlyUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  const u = url.trim().toLowerCase();
  if (u.startsWith('file:') || u.startsWith('about:') || u.startsWith('data:')) return true;
  const m = /^(?:https?:\/\/)?(?:[^@/]*@)?(\[[^\]]+\]|[^/:?#]+)/.exec(u);
  const host = m?.[1] ?? '';
  return host === 'localhost' || host.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(host)
    || host === '0.0.0.0' || host === '[::1]';
}

/**
 * 本机网址的「同一个服务」键: localhost / 127.0.0.1 / [::1] 视为同一台机, 只看端口。
 * 不是本机 http(s) 地址返回 null。用于打开网页前复用已开的标签
 * (11-12 巡检: 同一个本地服务在 Chrome 里开成 localhost:8000 和 127.0.0.1:8000 两个标签)。
 */
export function localOriginKey(url: string | null | undefined): string | null {
  if (!url) return null;
  let u: URL;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:(\/\/|[^0-9])/i.test(url.trim()) ? url.trim() : `http://${url.trim()}`); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  const h = u.hostname.toLowerCase();
  const local = h === 'localhost' || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '[::1]' || h === '::1' || h === '0.0.0.0';
  if (!local) return null;
  return `${u.protocol}//local:${u.port || (u.protocol === 'https:' ? '443' : '80')}`;
}
