export function providerNameFromUrl(raw: string): string {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  let url: URL;
  try { url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`); } catch { return ''; }
  const host = url.hostname.toLowerCase();
  if (!host) return '';
  if (/^[\d.]+$/.test(host) || host === 'localhost' || host.includes(':')) return url.port ? `${host}:${url.port}` : host;
  const parts = host.split('.').filter((p) => !/^(api|www|gateway|openai|v\d+)$/.test(p));
  if (parts.length === 0) return host;
  /* 去掉顶级域 (含 com.cn 这类两段) */
  const tlds = new Set(['com', 'cn', 'net', 'org', 'io', 'ai', 'vip', 'dev', 'app', 'top', 'xyz', 'cc', 'me', 'co', 'tech', 'cloud', 'site', 'pro', 'one', 'link', 'fun', 'store', 'shop']);
  while (parts.length > 1 && tlds.has(parts[parts.length - 1])) parts.pop();
  return parts[parts.length - 1] || host;
}
