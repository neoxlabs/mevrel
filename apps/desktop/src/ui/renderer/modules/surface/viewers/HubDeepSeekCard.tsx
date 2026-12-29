/**
 * A-19 OpenCode / Pi 接 DeepSeek —— Agent Hub「模型」页顶上一张卡。
 *
 *   来源一: Neox 里已经配好、带 DeepSeek 模型的服务 (比如 A6) —— 点一下, Key 由主进程直接从本机配置里拿, 不经界面。
 *   来源二: 自己的 Key —— 地址默认 DeepSeek 官方, 填 Key 和模型。
 *   配好: 写进它自己的配置 (原文件先备份), 并把 Hub 里它的默认模型设成 渠道/模型, 下一次派活就用它。
 */
import React, { useEffect, useState } from 'react';
import { hubLogo } from '../../agentHub/hubLogos';

type Source = { id: string; name: string; host: string; model: string };
type Existing = { providerId: string; name?: string; model?: string };
type DsApi = {
  agentHubDeepseekSources?: (t: string) => Promise<{ providers: Source[]; existing: Existing[] }>;
  agentHubDeepseekSetup?: (t: string, req: { neoxProviderId?: string; baseUrl?: string; apiKey?: string; model?: string }) =>
    Promise<{ ok: boolean; error?: string; file?: string; backup?: string; modelRef?: string }>;
};
const api = (): DsApi => ((window as unknown as { neox?: DsApi }).neox ?? {});

const Check = () => <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="m3.5 8.5 3 3 6-7" /></svg>;
const Key = () => <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden><circle cx="5.5" cy="10.5" r="3" /><path d="M7.7 8.3 13.5 2.5M11.5 4.5l1.5 1.5" /></svg>;

export const HubDeepSeekCard: React.FC<{ target: 'opencode' | 'pi'; current?: string; isZh: boolean; onDone: (modelRef: string) => void }> = ({ target, current, isZh, onDone }) => {
  const [src, setSrc] = useState<{ providers: Source[]; existing: Existing[] } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [own, setOwn] = useState(false);
  const [form, setForm] = useState({ baseUrl: '', apiKey: '', model: 'deepseek-chat' });
  const [res, setRes] = useState<{ ok: boolean; text: string; tip?: string } | null>(null);

  const load = () => { void api().agentHubDeepseekSources?.(target).then(setSrc).catch(() => setSrc({ providers: [], existing: [] })); };
  useEffect(load, [target]);

  const run = async (key: string, req: Parameters<NonNullable<DsApi['agentHubDeepseekSetup']>>[1]) => {
    setBusy(key); setRes(null);
    type R = Awaited<ReturnType<NonNullable<DsApi['agentHubDeepseekSetup']>>>;
    const r: R | undefined = await api().agentHubDeepseekSetup?.(target, req).catch((e): R => ({ ok: false, error: String(e?.message ?? e) }));
    setBusy(null);
    if (!r?.ok) { setRes({ ok: false, text: r?.error ?? (isZh ? '没配成' : 'Failed') }); return; }
    const file = (r.file ?? '').replace(/^\/Users\/[^/]+|^\/home\/[^/]+/, '~');
    setRes({ ok: true, text: r.modelRef ?? '', tip: `${file}${r.backup ? `\n${isZh ? '原文件备份' : 'Backup'}: ${r.backup}` : ''}` });
    setOwn(false);
    if (r.modelRef) onDone(r.modelRef);
    load();
  };

  return (
    <section className="nx-hub-card nx-hub-ds">
      <header>
        <img className="nx-hub-ds-logo" src={hubLogo('deepseek_harness')} alt="" draggable={false} />
        <b>{isZh ? '接 DeepSeek' : 'Use DeepSeek'}</b>
      </header>
      <div className="nx-hub-ds-src">
        {src === null && <i className="nx-hub-spin" aria-hidden />}
        {src?.providers.map((p) => {
          const done = src.existing.some((e) => e.model === p.model && current === `${e.providerId}/${e.model}`);
          return (
            <button key={p.id} type="button" className={`nx-hub-ds-chip${done ? ' is-on' : ''}`} disabled={!!busy}
              title={`${p.host} · ${p.model}`} onClick={() => void run(p.id, { neoxProviderId: p.id, model: p.model })}>
              {busy === p.id ? <i className="nx-hub-spin" aria-hidden /> : done ? <Check /> : null}
              <b>{p.name}</b><span>{p.model}</span>
            </button>
          );
        })}
        <button type="button" className={`nx-hub-ds-chip is-own${own ? ' is-open' : ''}`} disabled={!!busy} onClick={() => setOwn((v) => !v)}>
          <Key /><b>{isZh ? '自己的 Key' : 'My own key'}</b>
        </button>
      </div>
      {own && (
        <form className="nx-hub-ds-form" onSubmit={(e) => { e.preventDefault(); if (form.apiKey.trim()) void run('own', { baseUrl: form.baseUrl.trim() || undefined, apiKey: form.apiKey.trim(), model: form.model.trim() }); }}>
          <input className="is-mono" placeholder="https://api.deepseek.com" value={form.baseUrl} onChange={(e) => setForm({ ...form, baseUrl: e.target.value })} spellCheck={false} />
          <input className="is-mono" type="password" autoFocus placeholder="sk-…" value={form.apiKey} onChange={(e) => setForm({ ...form, apiKey: e.target.value })} autoComplete="off" />
          <input className="is-mono is-model" placeholder="deepseek-chat" value={form.model} onChange={(e) => setForm({ ...form, model: e.target.value })} spellCheck={false} />
          <button type="submit" className="nx-hub-btn is-pri" disabled={!form.apiKey.trim() || !!busy}>
            {busy === 'own' ? <i className="nx-hub-spin" aria-hidden /> : null}{isZh ? '配好' : 'Set up'}
          </button>
        </form>
      )}
      {res && (
        <div className={`nx-hub-ds-res ${res.ok ? 'is-ok' : 'is-bad'}`} title={res.tip}>
          {res.ok ? <><Check />{isZh ? '已接好, 派活默认用' : 'Ready, tasks now use'} <code>{res.text}</code></> : res.text}
        </div>
      )}
    </section>
  );
};
