import { defaultIsZh } from '../../../hooks/useI18n';

export type GateFacts = {
  guardOn: boolean | null;
  trusted: boolean | null;
  denied: string | null;
  country: string | null;
  expectCountry?: string;
  ip: string | null;
  lockIp?: string;
  /** 测速: null = 没测过 */
  hops: Array<{ ok: boolean; ms: number | null }> | null;
  testedAt: number | null;
  now?: number;
};

export type GateTag = { key: string; label: string; tone: 'ok' | 'warn' | 'bad' | 'muted' };
export type GateScore = { score: number; level: 'safe' | 'ok' | 'risky' | 'blocked'; tags: GateTag[]; veto?: string };

export function gateScore(f: GateFacts, zh = defaultIsZh()): GateScore {
  const now = f.now ?? Date.now();
  const tags: GateTag[] = [];
  const country = f.country?.toUpperCase() ?? null;
  /* 一票否决 */
  let veto: string | undefined;
  if (f.denied) veto = zh ? `出口在禁止地区 (${f.denied === '??' ? '测不出国家' : f.denied})` : `Blocked region (${f.denied})`;
  else if (f.lockIp && f.ip && f.ip !== f.lockIp) veto = zh ? '出口 IP 跟锁定的不一样' : 'Exit IP differs from the locked one';
  else if (f.expectCountry && country && country !== f.expectCountry.toUpperCase()) veto = zh ? `不是期望的 ${f.expectCountry}` : `Not ${f.expectCountry}`;

  let s = 0;
  if (f.guardOn) { s += 25; tags.push({ key: 'guard', label: zh ? '防护开' : 'Guard on', tone: 'ok' }); }
  else if (f.guardOn === false) tags.push({ key: 'guard', label: zh ? '防护关' : 'Guard off', tone: 'warn' });

  if (f.trusted) { s += 25; tags.push({ key: 'trusted', label: zh ? '常用网络' : 'Usual network', tone: 'ok' }); }
  else if (f.trusted === false) tags.push({ key: 'trusted', label: zh ? '陌生网络' : 'New network', tone: 'warn' });

  if (f.lockIp) {
    const same = !f.ip || f.ip === f.lockIp;
    if (same) s += 15;
    tags.push({ key: 'lock', label: zh ? (same ? 'IP 已锁定' : 'IP 变了') : (same ? 'IP locked' : 'IP changed'), tone: same ? 'ok' : 'bad' });
  } else tags.push({ key: 'lock', label: zh ? 'IP 没锁' : 'IP not locked', tone: 'muted' });

  if (f.expectCountry) {
    const same = !country || country === f.expectCountry.toUpperCase();
    if (same) s += 10;
    tags.push({ key: 'expect', label: zh ? `只从 ${f.expectCountry}` : `Only ${f.expectCountry}`, tone: same ? 'ok' : 'bad' });
  }

  if (f.hops && f.hops.length) {
    const allOk = f.hops.every((h) => h.ok);
    const worst = Math.max(...f.hops.map((h) => h.ms ?? 0));
    if (allOk) s += worst > 1500 ? 8 : 15;
    tags.push(allOk
      ? { key: 'lat', label: worst >= 1000 ? `${(worst / 1000).toFixed(1)}s` : `${worst}ms`, tone: worst > 1500 ? 'warn' : 'ok' }
      : { key: 'lat', label: zh ? '接口不通' : 'Unreachable', tone: 'bad' });
  }

  if (f.testedAt && now - f.testedAt < 10 * 60_000) s += 10;
  else tags.push({ key: 'stale', label: f.testedAt ? (zh ? '该重测了' : 'Retest') : (zh ? '还没测' : 'Not tested'), tone: 'muted' });

  if (veto) tags.unshift({ key: 'veto', label: veto, tone: 'bad' });
  const score = veto ? 0 : Math.max(0, Math.min(100, s));
  const level = veto ? 'blocked' : score >= 80 ? 'safe' : score >= 50 ? 'ok' : 'risky';
  return { score, level, tags, ...(veto ? { veto } : {}) };
}
