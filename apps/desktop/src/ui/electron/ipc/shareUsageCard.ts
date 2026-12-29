
export type UsageCardRequest = {
  theme?: 'dark' | 'light';
  zh?: boolean;
  /** 「近 30 天」「11/24」 */
  range: string;
  /** 「Claude Code」「claude-opus-5-5」 */
  scope: string;
  /** 官方 logo (data: URL, 渲染端转好; 离屏页加载不了应用里的资源) */
  logo?: string | null;
  /** 「Max 订阅」「API Key」「BYOK」「2 个账号」 */
  tags?: string[];
  usd: number | null;
  tokens: number;
  cacheRate: number | null;
  sessions: number;
  daily: number[];
  /** 柱子首尾的日期 (11/28, 11/26) */
  from?: string;
  to?: string;
  top: Array<[string, number, string]>;
  topTitle: string;
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const safeLogo = (s: unknown) => (typeof s === 'string' && /^data:image\/(png|svg\+xml|webp|jpeg);base64,[A-Za-z0-9+/=]+$/.test(s) && s.length < 400_000 ? s : null);

export function fmtCardTokens(n: number, zh: boolean): [string, string] {
  if (zh) {
    if (n >= 1e8) return [(n / 1e8).toFixed(n >= 1e10 ? 0 : 1), '亿'];
    if (n >= 1e4) return [(n / 1e4).toFixed(n >= 1e6 ? 0 : 1), '万'];
    return [String(Math.round(n)), ''];
  }
  if (n >= 1e9) return [(n / 1e9).toFixed(n >= 1e11 ? 0 : 1), 'B'];
  if (n >= 1e6) return [(n / 1e6).toFixed(n >= 1e8 ? 0 : 1), 'M'];
  if (n >= 1e3) return [(n / 1e3).toFixed(0), 'K'];
  return [String(Math.round(n)), ''];
}
const money = (u: number) => (u >= 1000 ? `$${Math.round(u).toLocaleString('en-US')}` : u >= 100 ? `$${Math.round(u)}` : `$${u.toFixed(u >= 10 ? 1 : 2)}`);

export function buildUsageCardHtml(req: UsageCardRequest, width = 720): string {
  const dark = req.theme !== 'light';
  const zh = req.zh !== false;
  const usd = req.usd == null ? null : money(req.usd);
  const [tokN, tokU] = fmtCardTokens(req.tokens, zh);
  const cache = req.cacheRate == null ? null : `${Math.round(req.cacheRate * 100)}`;
  const daily = req.daily.slice(-90);
  const activeDays = daily.filter((v) => v > 0).length;
  const avg = req.usd != null && activeDays > 1 ? money(req.usd / daily.length) : null;
  const max = Math.max(1, ...daily);
  const peak = daily.indexOf(Math.max(...daily));
  const bars = daily.map((v, i) => `<i class="${i === peak ? 'pk' : ''}" style="height:${Math.max(v > 0 ? 3 : 1.5, (v / max) * 100).toFixed(1)}%"></i>`).join('');
  const top = req.top.slice(0, 3).map(([n, share, val], i) => `
      <li><em>${i + 1}</em><span class="n">${esc(n)}</span><span class="b"><i style="width:${Math.max(2, share * 100).toFixed(1)}%"></i></span><span class="v">${esc(val)}</span></li>`).join('');
  const logo = safeLogo(req.logo);
  const tags = (req.tags ?? []).filter(Boolean).slice(0, 3).map((t, i) => `<span class="tag${i === 0 ? ' is-main' : ''}">${esc(t)}</span>`).join('');
  const stats = [
    [tokN, tokU, zh ? 'Tokens' : 'Tokens'],
    ...(cache ? [[cache, '%', zh ? '缓存命中' : 'Cache hit']] : []),
    [req.sessions.toLocaleString('en-US'), '', zh ? '会话' : 'Sessions'],
    ...(avg ? [[avg, '', zh ? '日均' : 'Per day']] : []),
  ].map(([v, u, l]) => `<div><strong>${esc(v)}${u ? `<small>${esc(u)}</small>` : ''}</strong><span>${esc(l)}</span></div>`).join('');
  const c = dark
    ? { bg: '#0b0a09', fg: '#f6f2ec', sub: 'rgba(246,242,236,.5)', faint: 'rgba(246,242,236,.08)', bar: 'rgba(246,242,236,.3)', glow: 'rgba(214,140,82,.26)', glow2: 'rgba(110,140,255,.08)', line: 'rgba(246,242,236,.09)', tag: 'rgba(246,242,236,.07)', tagMain: 'linear-gradient(180deg,rgba(243,201,139,.22),rgba(214,140,82,.14))', tagMainFg: '#f3c98b', hl: 'rgba(255,255,255,.06)' }
    : { bg: '#f8f5ef', fg: '#1b1814', sub: 'rgba(27,24,20,.5)', faint: 'rgba(27,24,20,.07)', bar: 'rgba(27,24,20,.26)', glow: 'rgba(214,140,82,.18)', glow2: 'rgba(110,140,255,.07)', line: 'rgba(27,24,20,.09)', tag: 'rgba(27,24,20,.06)', tagMain: 'linear-gradient(180deg,rgba(214,140,82,.2),rgba(214,140,82,.1))', tagMainFg: '#9a5a26', hl: 'rgba(255,255,255,.7)' };
  return `<!doctype html><html><head><meta charset="utf-8"><style>
  *{box-sizing:border-box;margin:0;padding:0}
  html,body{background:transparent}
  body{width:${width}px;font-family:"SF Pro Display","SF Pro Text",-apple-system,"PingFang SC","Helvetica Neue",sans-serif;color:${c.fg};-webkit-font-smoothing:antialiased;font-feature-settings:"tnum" 1,"ss01" 1}
  .card{position:relative;overflow:hidden;border-radius:20px;padding:36px 40px 30px;background:
    radial-gradient(560px 360px at 0% -10%, ${c.glow}, transparent 68%),
    radial-gradient(500px 320px at 105% 115%, ${c.glow2}, transparent 70%), ${c.bg};
    box-shadow: inset 0 0 0 1px ${c.line}, inset 0 1px 0 ${c.hl}}
  .hd{display:flex;align-items:center;gap:14px}
  .logo{width:44px;height:44px;border-radius:12px;flex:none;object-fit:contain;background:${c.faint};padding:7px;box-shadow:inset 0 0 0 1px ${c.line}}
  .who{display:flex;flex-direction:column;gap:7px;min-width:0}
  .who b{font-size:19px;font-weight:600;letter-spacing:-.01em;line-height:1}
  .tags{display:flex;gap:6px}
  .tag{font-size:11.5px;font-weight:500;line-height:1;padding:5px 9px;border-radius:999px;background:${c.tag};color:${c.sub}}
  .tag.is-main{background:${c.tagMain};color:${c.tagMainFg};box-shadow:inset 0 0 0 1px rgba(214,140,82,.28)}
  .range{margin-left:auto;align-self:flex-start;font-size:12.5px;font-weight:500;color:${c.sub};padding:6px 11px;border-radius:999px;box-shadow:inset 0 0 0 1px ${c.line}}
  .usd{margin-top:30px;font-size:92px;line-height:.95;font-weight:600;letter-spacing:-.05em;
    background:linear-gradient(175deg, ${c.fg} 35%, ${dark ? 'rgba(246,242,236,.55)' : 'rgba(27,24,20,.62)'});-webkit-background-clip:text;color:transparent}
  .usd.none{font-size:56px}
  .note{margin-top:10px;font-size:12px;color:${c.sub}}
  .stats{display:flex;margin-top:26px;padding:16px 0;border-top:1px solid ${c.line};border-bottom:1px solid ${c.line}}
  .stats div{flex:1;display:flex;flex-direction:column;gap:6px;padding:0 18px;border-left:1px solid ${c.line}}
  .stats div:first-child{padding-left:0;border-left:0}
  .stats strong{font-size:26px;font-weight:600;letter-spacing:-.025em;line-height:1}
  .stats strong small{font-size:14px;font-weight:500;margin-left:2px;color:${c.sub}}
  .stats span{font-size:12px;color:${c.sub}}
  .bars{display:flex;align-items:flex-end;gap:3px;height:92px;margin-top:26px}
  .bars i{flex:1;border-radius:2.5px 2.5px 1px 1px;background:${c.bar}}
  .bars i.pk{background:linear-gradient(180deg,#f5d29b,#d68c52);box-shadow:0 0 22px rgba(214,140,82,.5)}
  .axis{display:flex;justify-content:space-between;margin-top:8px;padding-top:7px;border-top:1px solid ${c.line};font-size:11px;color:${c.sub}}
  .top{margin-top:24px}
  .top h4{font-size:12px;font-weight:500;color:${c.sub};margin-bottom:8px}
  .top ul{list-style:none}
  .top li{display:grid;grid-template-columns:16px minmax(0,1.3fr) minmax(0,1fr) auto;align-items:center;gap:12px;height:30px;font-size:14px}
  .top li em{font-style:normal;font-size:11px;color:${c.sub}}
  .top .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:"SF Mono",ui-monospace,Menlo,monospace;font-size:12.5px;letter-spacing:-.01em}
  .top .b{height:4px;border-radius:2px;background:${c.faint};overflow:hidden}
  .top .b i{display:block;height:100%;border-radius:2px;background:${dark ? 'linear-gradient(90deg,rgba(246,242,236,.5),#f6f2ec)' : 'linear-gradient(90deg,rgba(27,24,20,.4),#1b1814)'}}
  .top .v{font-weight:600;font-size:13.5px}
  </style></head><body><div class="card">
    <div class="hd">
      ${logo ? `<img class="logo" src="${logo}">` : ''}
      <div class="who"><b>${esc(req.scope)}</b>${tags ? `<div class="tags">${tags}</div>` : ''}</div>
      <span class="range">${esc(req.range)}</span>
    </div>
    <div class="usd${usd ? '' : ' none'}">${usd ? esc(usd) : `${esc(tokN)}${esc(tokU)} tokens`}</div>
    ${usd ? `<div class="note">${zh ? '按官方 API 价折算' : 'At official API prices'}</div>` : ''}
    <div class="stats">${stats}</div>
    ${daily.length > 1 ? `<div class="bars">${bars}</div>${req.from && req.to ? `<div class="axis"><span>${esc(req.from)}</span><span>${esc(req.to)}</span></div>` : ''}` : ''}
    ${top ? `<div class="top"><h4>${esc(req.topTitle)}</h4><ul>${top}</ul></div>` : ''}
  </div></body></html>`;
}
