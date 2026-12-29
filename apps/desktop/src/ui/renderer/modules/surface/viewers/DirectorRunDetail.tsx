
import React from 'react';
import { DASH, fmtMs, formatTokens, NEOX_ACCOUNT, type RunRow } from './directorUsageFormat';

const STEP_CAP = 40;
/** 渠道 / kind 里不是信息的值 */
const NOISE = /^(unknown|none|null|—|-)$|登录状态|跑一次才知道/i;

export const DirectorRunDetail: React.FC<{ r: RunRow; zh: boolean }> = ({ r, zh }) => {
  const neox = r.agentId === NEOX_ACCOUNT;
  const t = (n: number | null) => formatTokens(n, zh);
  const cached = r.cachedInput ?? 0;
  const fresh = Math.max(0, (r.input ?? 0) - cached);
  const out = r.output ?? 0;
  const reason = Math.min(out, r.reasoning ?? 0);
  const totalTok = cached + fresh + out;

  /* 时间轴: 首字 / 模型在算 (去掉首字) / 其余 (工具、等待…) */
  const dur = r.durationMs ?? null;
  const ttft = r.ttftMs != null && r.ttftMs > 0 ? r.ttftMs : null;
  const model = r.modelMs != null && r.modelMs > 0 ? Math.max(0, r.modelMs - (ttft ?? 0)) : null;
  const rest = dur != null ? Math.max(0, dur - (ttft ?? 0) - (model ?? 0)) : null;
  const speed = r.decodeTokPerSec != null && r.decodeTokPerSec > 0 ? r.decodeTokPerSec : null;

  const steps = r.steps ?? [];
  const stepMax = Math.max(1, ...steps.map((s) => s.durationMs ?? 0));
  const shown = steps.slice(0, STEP_CAP);
  const chips = [
    r.cliVersion && { k: 'cli', icon: 'cli', text: r.cliVersion, title: zh ? 'CLI 版本' : 'CLI version' },
    r.channel && !NOISE.test(r.channel) && { k: 'channel', icon: 'link', text: r.channel },
    r.kind && !NOISE.test(r.kind) && { k: 'kind', icon: 'tag', text: r.kind },
  ].filter(Boolean) as Array<{ k: string; icon: string; text: string; title?: string }>;

  return (
    <div className="nx-du-detail2">
      {/* tokens */}
      <div className="nx-du-d2-row">
        <div className="nx-du-d2-main">
          <div className="nx-du-d2-bar" title={`${zh ? '缓存命中' : 'Cached'} ${t(cached)} · ${zh ? '新输入' : 'Input'} ${t(fresh)} · ${zh ? '输出' : 'Output'} ${t(out)}${reason ? ` (${zh ? '推理' : 'reasoning'} ${t(reason)})` : ''}`}>
            {cached > 0 && <i className="is-cached" style={{ flexGrow: cached }} />}
            {fresh > 0 && <i className="is-fresh" style={{ flexGrow: fresh }} />}
            {out - reason > 0 && <i className="is-out" style={{ flexGrow: out - reason }} />}
            {reason > 0 && <i className="is-reason" style={{ flexGrow: reason }} />}
            {totalTok === 0 && <i className="is-none" style={{ flexGrow: 1 }} />}
          </div>
          <div className="nx-du-d2-nums">
            <span><i className="is-cached" /><em>{zh ? '缓存' : 'Cached'}</em>{t(cached)}</span>
            <span><i className="is-fresh" /><em>{zh ? '输入' : 'Input'}</em>{t(fresh)}</span>
            <span><i className="is-out" /><em>{zh ? '输出' : 'Output'}</em>{t(out)}</span>
            {reason > 0 && <span><i className="is-reason" /><em>{zh ? '推理' : 'Reasoning'}</em>{t(reason)}</span>}
            {r.cacheCreation != null && r.cacheCreation > 0 && <span><i className="is-write" /><em>{zh ? '缓存写入' : 'Cache write'}</em>{t(r.cacheCreation)}</span>}
          </div>
        </div>
        <div className="nx-du-d2-side">
          {r.reportedCostUsd != null && <b title={zh ? 'CLI 自报费用' : 'Cost reported by the CLI'}>${r.reportedCostUsd.toFixed(r.reportedCostUsd >= 10 ? 1 : 2)}</b>}
          {r.equivalentUsd != null && r.reportedCostUsd == null && <b title={zh ? '按 API 价折算' : 'At API prices'}>≈${r.equivalentUsd.toFixed(r.equivalentUsd >= 10 ? 1 : 3)}</b>}
        </div>
      </div>

      {/* 时间 */}
      <div className="nx-du-d2-row">
        <div className="nx-du-d2-main">
          <div className="nx-du-d2-time">
            {ttft != null && <i className="is-ttft" style={{ flexGrow: ttft }} title={`${neox ? (zh ? '首个动作' : 'First action') : (zh ? '首字' : 'TTFT')} ${fmtMs(ttft)}`} />}
            {model != null && model > 0 && <i className="is-model" style={{ flexGrow: model }} title={`${zh ? '模型在算' : 'Model'} ${fmtMs(model)}`} />}
            {rest != null && rest > 0 && <i className="is-rest" style={{ flexGrow: rest }} title={`${zh ? '工具 / 等待' : 'Tools / waiting'} ${fmtMs(rest)}`} />}
          </div>
          <div className="nx-du-d2-nums">
            {ttft != null && <span><i className="is-ttft" /><em>{neox ? (zh ? '首个动作' : 'First action') : (zh ? '首字' : 'TTFT')}</em>{fmtMs(ttft)}</span>}
            {model != null && model > 0 && <span><i className="is-model" /><em>{zh ? '模型' : 'Model'}</em>{fmtMs(model)}</span>}
            {rest != null && rest > 0 && <span><i className="is-rest" /><em>{zh ? '工具 / 等待' : 'Tools / wait'}</em>{fmtMs(rest)}</span>}
            <span className="is-total">{dur == null ? DASH : fmtMs(dur)}</span>
          </div>
        </div>
        <div className="nx-du-d2-side">
          <span className="nx-du-d2-kpi" title={zh ? '生成速度 (tokens / 秒)' : 'Decode speed (tokens/s)'}>
            <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden><path d="M8 1.5 3 8h4l-1 4.5L11 6H7z" /></svg>
            <b>{speed == null ? DASH : Math.round(speed)}</b><small>tok/s</small>
          </span>
          {r.turns != null && (
            <span className="nx-du-d2-kpi" title={zh ? '模型调用次数' : 'Model calls'}>
              <svg viewBox="0 0 14 14" width="12" height="12" aria-hidden><path d="M2.5 7a4.5 4.5 0 1 0 1.3-3.2M2.5 2.5v2.7h2.7" /></svg>
              <b>{r.turns}</b>
            </span>
          )}
        </div>
      </div>

      {shown.length > 0 && (
        <ol className="nx-du-d2-steps">
          {shown.map((s, i) => (
            <li key={i} className={s.ok ? '' : 'is-bad'} title={s.failure ?? s.name}>
              <span>{s.name}</span>
              <s><i style={{ transform: `scaleX(${(s.durationMs ?? 0) / stepMax})` }} /></s>
              <b>{s.durationMs == null ? DASH : fmtMs(s.durationMs)}</b>
            </li>
          ))}
          {steps.length > STEP_CAP && <li className="is-more">+{steps.length - STEP_CAP}</li>}
        </ol>
      )}
      {!r.ok && r.error && <p className="nx-du-derr" title={r.error}>{r.error}</p>}
      {chips.length > 0 && (
        <div className="nx-du-d2-chips">
          {chips.map((c) => <span key={c.k} title={c.title}>{c.text}</span>)}
        </div>
      )}
    </div>
  );
};

export default DirectorRunDetail;
