/**
 * 输入框「上下文」这一层 (12-10 重排)。
 *
 *   左: 窗口占用 —— 一根分段条 (系统 / 工具定义 / 对话 / 工具结果 各一色, 自动压缩线一道竖刻度) + 分项。
 *   右: 订阅额度 (商业插槽, 没开通就没有) + 缓存与速度 (本次请求 / 本会话 两档, 一根读/写/未命中的分段条)。
 *       右栏永远有内容, 两栏不会塌成一栏留一大块空。
 *   压缩 / 设置 是右上角两个图标, 不再各占一整行。
 */
import React from 'react';
import { UiSlot } from '../shell/uiSlots';
import { formatCachePercent, measuredRequestSpeed, requestCacheFraction } from '../../state/requestMetrics';

const pos = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const fmtTok = (n: number) => (n >= 1_000_000 ? `${Math.round((n / 1_000_000) * 10) / 10}M` : n >= 10_000 ? `${Math.round(n / 1000)}k` : n >= 1000 ? `${(Math.round(n / 100) / 10).toFixed(1)}k` : String(Math.round(n)));
const ico = (d: React.ReactNode) => (
  <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);

type Seg = { key: string; label: string; value: number; color: string };

function SegBar({ segs, total, mark }: { segs: Seg[]; total: number; mark?: number }) {
  let x = 0;
  return (
    <div className="nx-cu__bar" role="presentation">
      {total > 0 && segs.map((s) => {
        const w = Math.min(1, s.value / total);
        const el = <span key={s.key} style={{ left: `${x * 100}%`, width: `${w * 100}%`, background: s.color }} title={`${s.label} ${fmtTok(s.value)}`} />;
        x += w;
        return el;
      })}
      {mark != null && mark > 0 && mark < 1 && <i className="nx-cu__mark" style={{ left: `${mark * 100}%` }} />}
    </div>
  );
}

function Legend({ segs, total }: { segs: Seg[]; total: number }) {
  return (
    <div className="nx-cu__legend">
      {segs.filter((s) => s.value > 0).map((s) => (
        <div key={s.key} className="nx-cu__row" title={total > 0 ? `${Math.round((s.value / total) * 1000) / 10}%` : undefined}>
          <i style={{ background: s.color }} aria-hidden />
          <span>{s.label}</span>
          <b>{fmtTok(s.value)}</b>
        </div>
      ))}
    </div>
  );
}

export interface ContextUsagePanelProps {
  isZh: boolean;
  used: number;
  max: number;
  untilCompact: number;
  compactAt: number;
  breakdown?: any;
  sessionCache?: any;
  latestRequest?: any;
  compactDisabled: string | null;
  compacting: boolean;
  onCompact: () => void;
  onSettings: () => void;
}

export function ContextUsagePanel(p: ContextUsagePanelProps) {
  const t = (zh: string, en: string) => (p.isZh ? zh : en);
  const [scope, setScope] = React.useState<'req' | 'session'>('session');
  const rootRef = React.useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = React.useState(false);
  const [page, setPage] = React.useState<'ctx' | 'cache'>('ctx');
  React.useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < 480));
    ro.observe(el);
    setNarrow(el.clientWidth < 480);
    return () => ro.disconnect();
  }, []);

  /* ── 左: 窗口占用 ── */
  const b = p.breakdown ?? {};
  const d = b.details ?? {};
  const detailSegs: Seg[] = [
    { key: 'sys', label: t('系统提示', 'System prompt'), value: pos(d.systemPromptTokens) + pos(d.agentPrefixTokens), color: '#9aa1ad' },
    { key: 'hidden', label: t('注入的指令', 'Injected instructions'), value: pos(d.hiddenInstructionsTokens), color: '#757d8a' },
    { key: 'defs', label: t('工具定义', 'Tool definitions'), value: pos(d.toolDefinitionsTokens), color: '#5f6b85' },
    { key: 'user', label: t('你的消息', 'Your messages'), value: pos(d.userTextTokens), color: '#3b82f6' },
    { key: 'asst', label: t('回复', 'Replies'), value: pos(d.assistantTextTokens), color: '#7aa9f7' },
    { key: 'att', label: t('附件与图片', 'Attachments & images'), value: pos(d.attachmentTextTokens) + pos(d.imageDescriptionTokens) + pos(d.fileDescriptionTokens), color: '#3fb7b0' },
    { key: 'call', label: t('工具调用', 'Tool calls'), value: pos(d.toolCallTokens), color: '#f0b45a' },
    { key: 'result', label: t('工具结果', 'Tool results'), value: pos(d.toolResultTokens), color: '#d9822b' },
  ];
  const hasDetails = detailSegs.some((s) => s.value > 0);
  const segs: Seg[] = hasDetails ? detailSegs : [
    { key: 'sys', label: t('系统', 'System'), value: pos(b.systemTokens), color: '#8b93a1' },
    { key: 'convo', label: t('消息', 'Messages'), value: pos(b.messageTokens), color: '#3b82f6' },
    { key: 'io', label: t('工具', 'Tools'), value: pos(b.toolTokens), color: '#e8a33a' },
  ];
  const segSum = segs.reduce((a, s) => a + s.value, 0);
  /* 分项是估算, 总量以上游实报的 used 为准: 按比例摊到 used 上, 条宽 = used / max */
  const scale = segSum > 0 && p.used > 0 ? p.used / segSum : 1;
  const scaled = segs.map((s) => ({ ...s, value: s.value * scale }));
  const pct = p.max ? Math.min(100, (p.used / p.max) * 100) : 0;

  /* ── 右: 缓存与速度 ── */
  const sc = p.sessionCache;
  const req = p.latestRequest;
  const src = scope === 'session' ? sc : req;
  const read = pos(src?.cacheReadTokens);
  const write = pos(src?.cacheWriteTokens);
  const inTotal = scope === 'session'
    ? (pos(sc?.inputTokens) || pos(sc?.baseInputTokens) + read + write)
    : pos(req?.inputTokens);
  const miss = Math.max(0, inTotal - read - write);
  const hit = scope === 'session'
    ? (inTotal > 0 ? read / inTotal : null)
    : requestCacheFraction(req);
  const out = pos(src?.outputTokens);
  const speed = measuredRequestSpeed(req);
  const cacheSegs: Seg[] = [
    { key: 'read', label: t('读缓存', 'Cache read'), value: read, color: '#34c38f' },
    { key: 'write', label: t('写缓存', 'Cache write'), value: write, color: '#e8a33a' },
    { key: 'miss', label: t('未命中', 'Uncached'), value: miss, color: '#8b93a1' },
  ];

  /* 压缩 (字) + 设置 (图标): 宽时挂在「上下文」那行右端, 窄时浮在右上角 */
  const acts = (
    <div className="nx-cu__acts">
      <button
        type="button"
        className="nx-cu__act is-text"
        disabled={!!p.compactDisabled || p.compacting}
        title={p.compactDisabled ?? t('压缩上下文: 把较早的对话总结成一段, 腾出空间', 'Summarize older turns to free space')}
        onClick={p.onCompact}
      >
        {ico(<path d="M12 3v6m0 0-3-3m3 3 3-3M12 21v-6m0 0-3 3m3-3 3 3M4 12h16" />)}
        <span>{p.compacting ? t('压缩中…', 'Compacting…') : t('压缩', 'Compact')}</span>
      </button>
      <button type="button" className="nx-cu__act" title={t('上下文设置', 'Context settings')} aria-label={t('上下文设置', 'Context settings')} onClick={p.onSettings}>
        {ico(<><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" /></>)}
      </button>
    </div>
  );

  return (
    <div ref={rootRef} className={`nx-cu${narrow ? ` is-narrow is-page-${page}` : ''}`}>
      {narrow && (
        <div className="nx-cu__pages" role="tablist">
          <button type="button" role="tab" aria-selected={page === 'ctx'} className={page === 'ctx' ? 'is-on' : ''} onClick={() => setPage('ctx')}>{t('上下文', 'Context')}</button>
          <button type="button" role="tab" aria-selected={page === 'cache'} className={page === 'cache' ? 'is-on' : ''} onClick={() => setPage('cache')}>{t('缓存与额度', 'Cache & quota')}</button>
        </div>
      )}
      {narrow && acts}
      <div className="nx-cu__cols">
        <section className="nx-cu__col">
          <div className="nx-cu__head"><span className="nx-cu__title">{t('上下文', 'Context')}</span>{!narrow && acts}</div>
          <div className="nx-cu__big">
            <b>{fmtTok(p.used)}</b><span>/ {p.max ? fmtTok(p.max) : '—'}</span>
            <em>{p.max ? `${pct < 1 && pct > 0 ? '<1' : Math.round(pct)}%` : ''}</em>
          </div>
          {/* 条 = 已用这部分的构成 (1M 窗口里 2% 画成窗口比例就只剩一个点, 看不出任何东西); 占窗口多少看右上角百分比 */}
          <SegBar segs={scaled} total={p.used} />
          <Legend segs={scaled} total={p.used} />
          {p.max > 0 && (
            <div className="nx-cu__row is-plain"><span>{t('距自动压缩', 'Until auto-compact')}</span><b>{fmtTok(p.untilCompact)}</b></div>
          )}
        </section>
        <section className="nx-cu__col is-right">
          {/* 缓存放最上: 标题 / 大数字 / 条 跟左栏一行一行对齐; 额度 (有套餐才有) 接在下面 */}
          <div className="nx-cu__cache">
            <div className="nx-cu__head">
              <span className="nx-cu__title">{t('缓存', 'Cache')}</span>
              <div className="nx-cu__seg" role="tablist">
                <button type="button" role="tab" aria-selected={scope === 'req'} className={scope === 'req' ? 'is-on' : ''} onClick={() => setScope('req')}>{t('本次请求', 'Last request')}</button>
                <button type="button" role="tab" aria-selected={scope === 'session'} className={scope === 'session' ? 'is-on' : ''} onClick={() => setScope('session')}>{t('本会话', 'Session')}</button>
              </div>
            </div>
            <div className="nx-cu__big">
              <b>{formatCachePercent(hit)}</b>
              <span>{t('命中', 'hit')}</span>
              <em>{inTotal > 0 ? `${fmtTok(inTotal)} ${t('输入', 'in')}` : ''}</em>
            </div>
            <SegBar segs={cacheSegs} total={inTotal} />
            <Legend segs={cacheSegs} total={inTotal} />
            {out > 0 && <div className="nx-cu__row is-plain"><span>{t('输出', 'Output')}</span><b>{fmtTok(out)}</b></div>}
            {scope === 'req' && speed && (
              <div className="nx-cu__row is-plain"><span>{t('输出速度', 'Output speed')}</span><b>{speed.tokensPerSecond >= 100 ? Math.round(speed.tokensPerSecond) : speed.tokensPerSecond.toFixed(1)} tok/s</b></div>
            )}
            {scope === 'session' && pos(sc?.requests) > 0 && (
              <div className="nx-cu__row is-plain"><span>{t('请求次数', 'Requests')}</span><b>{sc.requests}</b></div>
            )}
          </div>
          <div className="nx-cu__quota"><UiSlot name="composer.quota.rows" props={{}} /></div>
        </section>
      </div>
    </div>
  );
}
