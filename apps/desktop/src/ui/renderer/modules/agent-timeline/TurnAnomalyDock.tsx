
import React from 'react';
import { useI18n } from '../../hooks/useI18n';
import { useAgentModeVariant } from '../../hooks/useAgentModeVariant';
import { IconStop, IconAlert, IconChevronDown } from '../shell/shellIcons';
import { INTERRUPTED_NOTICE_ID_PREFIX, isReconnectEntry } from './turnAnomaly';
import { translateError } from '../../i18n/errors';
import { useNeoxRuntimeOptional } from '../../app/NeoxRuntimeContext';
import { isLineDownCode, noteModelLineDown } from '../../state/modelLineHealth';
import {
  AUTO_RETRY_MAX, cancelAutoRetry, getAutoRetryState, subscribeAutoRetry,
} from '../../state/turnAutoRetry';
import type { TimelineEntry } from '../../utils/workspaceUtils';
import { byokFailureText, classifyByokFailure, isByokModel, openModelPicker, openProvidersSettings } from './byokAnomaly';
import { zhToolLabel } from './mapTimeline';
import { humanizeToolText } from './humanizeToolText';

type ReconnectEntry = TimelineEntry & {
  reconnectAttempt?: number; reconnectMaxRetries?: number; reconnectDelayMs?: number; reconnectErrorCode?: string;
  reconnectSeq?: number; reconnectSince?: number; reconnectLineDown?: boolean;
};
type ErrEntry = TimelineEntry & {
  errorCode?: string; errorMessage?: string; errorSuggestion?: string; errorRetryable?: boolean;
  errorRepeatCount?: number; errorLastAt?: number; errorRequestId?: string;
};

const MAX_INLINE_ROWS = 2;

function clock(ts?: number): string | undefined {
  if (!ts || !Number.isFinite(ts)) return undefined;
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 自动重试的进度圈 + 倒计时 —— 每 250ms 重算一次, 只在真的在等的时候挂。 */
function useAutoRetryTick(active: boolean): number {
  const [, force] = React.useState(0);
  React.useEffect(() => {
    if (!active) return;
    const id = setInterval(() => force((n) => n + 1), 250);
    return () => clearInterval(id);
  }, [active]);
  return 0;
}

/** 环形进度: 走过的比例 = 已用掉的等待时间。纯展示, 不带文字。 */
const ProgressRing: React.FC<{ ratio: number }> = ({ ratio }) => {
  const r = 6, c = 2 * Math.PI * r;
  const p = Math.max(0, Math.min(1, ratio));
  return (
    <svg className="atl-anomaly__ring" width="16" height="16" viewBox="0 0 16 16" aria-hidden>
      <circle cx="8" cy="8" r={r} className="atl-anomaly__ring-track" />
      <circle
        cx="8" cy="8" r={r} className="atl-anomaly__ring-fill"
        strokeDasharray={`${c}`} strokeDashoffset={`${c * (1 - p)}`}
        transform="rotate(-90 8 8)"
      />
    </svg>
  );
};

const AnomalyRow: React.FC<{
  entry: TimelineEntry;
  sessionId: string | null;
  onDismiss?: (entryId: string) => void;
  onRetry?: () => void;
  onContinue?: () => void;
  canContinue?: boolean;
}> = ({ entry, sessionId, onDismiss, onRetry, onContinue, canContinue }) => {
  const { isZh, language } = useI18n();
  /* Work: 错误码 (PROXY_UPSTREAM_FAILED 之类) 不上行 —— 只说人话; 码仍在展开详情和复制内容里, 反馈时用得上 */
  const { isWork } = useAgentModeVariant();
  const [open, setOpen] = React.useState(false);
  const [, bump] = React.useState(0);

  const stopped = String(entry.id).startsWith(INTERRUPTED_NOTICE_ID_PREFIX);
  const isToolFailure = entry.type === 'tool_error';
  /* 传输层正在自己重连 —— 只展示进度, **不叠加**我们这层的自动重试 (会变成两套重试打架)。 */
  const reconnect = isReconnectEntry(entry) ? (entry as ReconnectEntry) : null;
  const lineDown = !!reconnect && (reconnect.reconnectLineDown === true || isLineDownCode(reconnect.reconnectErrorCode));
  const runtime = useNeoxRuntimeOptional();
  const modelName = runtime?.selectedModel?.name ?? null;
  const standardName = modelName && /-promo$/i.test(modelName) ? modelName.replace(/-promo$/i, '') : null;
  /* 记一笔, 模型菜单据此给它挂「线路异常」(state/modelLineHealth.ts) */
  React.useEffect(() => { if (lineDown) noteModelLineDown(modelName); }, [lineDown, modelName, reconnect?.reconnectSeq]);
  /* 停掉这一轮再换: 重试是在旧模型上跑的, 不停的话换了也要等它重试完才生效 */
  const switchAway = async () => {
    try { await runtime?.stopCurrent?.(); } catch { /* 已经停了也行 */ }
    if (standardName) {
      window.dispatchEvent(new CustomEvent('neox:switch-model', { detail: { name: standardName, from: 'line-down' } }));
      /* 停止的收尾 (落库 / 清 streaming 标记) 是异步的, 稍等再续; 续不上时「已停止」那行自己带「继续」 */
      window.setTimeout(() => window.dispatchEvent(new CustomEvent('neox:continue-last-prompt')), 400);
    } else {
      window.dispatchEvent(new CustomEvent('neox:open-model-picker', { detail: { from: 'line-down' } }));
    }
  };
  const e = entry as ErrEntry;
  const seenAt = e.errorLastAt ?? e.timestamp ?? 0;
  /* 左侧工具名: `call_tool` / `tool_search` 是内部包装, 对用户没意义 → 不显示;
   * 其余给中文显示名 (没有映射就保留原名)。 */
  const toolLabel = e.toolName && !/^(call_tool|tool_search)$/i.test(e.toolName)
    ? (isZh ? (zhToolLabel(e.toolName) ?? e.toolName) : e.toolName)
    : '';

  const continueMode = !!canContinue && !!onContinue;
  const primaryFire = continueMode ? onContinue : onRetry;


  React.useEffect(() => subscribeAutoRetry(() => bump((n) => n + 1)), []);
  const auto = sessionId ? getAutoRetryState(sessionId) : null;
  const autoHere = auto && auto.entryId === entry.id ? auto : null;
  const waiting = !!autoHere?.nextAt;
  useAutoRetryTick(waiting);

  /* 圈走满 = 等待结束 (已用掉的 / 这一档退避总时长)。 */
  const leftMs = autoHere?.nextAt ? Math.max(0, autoHere.nextAt - Date.now()) : 0;
  const ratio = waiting && autoHere?.waitMs ? 1 - leftMs / autoHere.waitMs : 1;

  const dismiss = onDismiss ? () => { cancelAutoRetry(sessionId); onDismiss(entry.id); } : undefined;
  /* 「Session is still running」: 上一轮还活着 (多半在等你回答 / 批准)。重试 / 继续只会再撞一次 (11-04 走查 F48),
   * 不给按钮, 文案说清楚先处理什么 */
  const busySession = /still running/i.test(String(e.errorMessage || e.detail || ''));
  const retryNow = primaryFire && !busySession ? () => { cancelAutoRetry(sessionId); primaryFire(); } : undefined;

  const humanize = (raw: string): string => {
    const t = raw.trim();
    /* 12-11 巡检: 老会话落盘的那句「…可能是 BYOK 服务商响应异常 / 上游 provider 崩溃」和英文「Request failed with status code 400」 */
    if (/BYOK 服务商响应异常|上游 provider 崩溃/.test(t)) return isZh ? '这次请求没成功，也没有收到原因。可以重试或换个模型。' : t;
    if (!t.startsWith('{') && !t.startsWith('[')) return humanizeToolText(t) ?? t;
    try {
      const o = JSON.parse(t) as Record<string, unknown>;
      const pick = [o.summary, o.message, o.error, o.detail].find((v) => typeof v === 'string' && v.trim());
      if (typeof pick === 'string') return pick.trim();
    } catch { /* 不是完整 JSON (被截断过) —— 也别原样显示 */ }
    const m = /"(?:summary|message|error)"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(t);
    if (m) { try { return JSON.parse(`"${m[1]}"`) as string; } catch { return m[1]; } }
    return isZh ? '工具返回了无法解析的结果' : 'Tool returned an unreadable result';
  };

  const rawTitle = e.errorMessage || e.detail || entry.title || (isZh ? '未知错误' : 'Unknown error');
  /* 自带 Key 出错 (U-6): Key 无效 / 额度用完 / 连不上 各一句人话 + 一个出路; 前两类不给重试 (只会再撞一次) */
  const byok = !stopped && !isToolFailure && isByokModel(runtime?.selectedModel)
    ? classifyByokFailure(reconnect ? reconnect.reconnectErrorCode : e.errorCode, reconnect ? (entry.detail || entry.title) : rawTitle)
    : null;
  const byokBlocked = byok === 'key' || byok === 'quota';
  const title = byok
    ? byokFailureText(byok, isZh)
    : busySession
    ? (isZh ? '上一轮还没结束（可能在等你回答或批准），先处理它再发' : 'The previous turn is still going (maybe waiting on you) — handle it first, then send')
    : lineDown
    ? (() => {
        const seq = reconnect!.reconnectSeq ?? reconnect!.reconnectAttempt ?? 1;
        const min = reconnect!.reconnectSince ? Math.floor((Date.now() - reconnect!.reconnectSince) / 60_000) : 0;
        return isZh
          ? `这个模型的线路暂时不可用 · 第 ${seq} 次重试${min >= 1 ? ` · 已 ${min} 分钟` : ''}`
          : `This model's route is down · attempt ${seq}${min >= 1 ? ` · ${min} min` : ''}`;
      })()
    : reconnect
    ? (entry.title || (isZh ? '连接异常, 重试中' : 'Connection problem — retrying'))
    : stopped
    ? [String(entry.title || '').trim(), String(entry.detail || '').trim()].filter(Boolean).join(' · ')
      || (isZh ? '已停止' : 'Stopped')
    : humanize(translateError(e.errorCode, language, rawTitle).message || rawTitle);

  const stuckRequest = !reconnect && !stopped && (e.errorRepeatCount ?? 0) >= 2
    && /^(request\.|INVALID_REQUEST$|BAD_REQUEST$|HTTP_400$|HTTP_422$)/.test(String(e.errorCode || ''));
  const repeat = e.errorRepeatCount && e.errorRepeatCount > 1
    ? (isZh ? `失败 ${e.errorRepeatCount} 次` : `${e.errorRepeatCount} failures`)
    : null;

  return (
    <div className={`atl-anomaly__row${stopped ? ' is-stopped' : ' is-error'}${open ? ' is-open' : ''}`}>
      <div className="atl-anomaly__line">
        <span className="atl-anomaly__icon" aria-hidden>
          {stopped ? <IconStop size={13} /> : <IconAlert size={13} />}
        </span>
        {/* 只露工具名; RUNTIME_ERROR / TIMELINE_TURN_WITHOUT_EVENTS 这种内部代码对用户没意义 (11-04 走查 F44),
          * 挪到展开后的详情里给反馈用 */}
        {!stopped && !isWork && isToolFailure && toolLabel && (
          <span className="atl-anomaly__code">{toolLabel}</span>
        )}
        <span className="atl-anomaly__text" title={title}>{title}</span>

        {reconnect && (
          <span className="atl-anomaly__auto is-running" title={reconnect.reconnectErrorCode || ''}>
            <span className="atl-anomaly__spin" aria-hidden />
            {reconnect.reconnectDelayMs
              ? (isZh ? `${(reconnect.reconnectDelayMs / 1000).toFixed(1)}s 后再试` : `retry in ${(reconnect.reconnectDelayMs / 1000).toFixed(1)}s`)
              : (isZh ? '重连中' : 'reconnecting')}
          </span>
        )}
        {lineDown && runtime && (
          <button type="button" className="atl-anomaly__btn atl-anomaly__btn--retry" onClick={() => { void switchAway(); }}>
            {standardName ? (isZh ? '换回标准版继续' : 'Use standard & continue') : (isZh ? '换个模型' : 'Switch model')}
          </button>
        )}
        {!reconnect && waiting && autoHere && (
          <span className="atl-anomaly__auto" title={isZh ? '可恢复的故障, 正在自动重试' : 'Recoverable — retrying automatically'}>
            <ProgressRing ratio={ratio} />
            {isZh
              ? `自动重试 ${autoHere.attempt + 1}/${AUTO_RETRY_MAX} · ${Math.ceil(leftMs / 1000)}s`
              : `Retry ${autoHere.attempt + 1}/${AUTO_RETRY_MAX} · ${Math.ceil(leftMs / 1000)}s`}
          </span>
        )}
        {!reconnect && !waiting && autoHere && !autoHere.exhausted && (
          <span className="atl-anomaly__auto is-running">
            <span className="atl-anomaly__spin" aria-hidden />
            {isZh ? `第 ${autoHere.attempt}/${AUTO_RETRY_MAX} 次重试中` : `Retrying ${autoHere.attempt}/${AUTO_RETRY_MAX}`}
          </span>
        )}
        {autoHere?.exhausted && (
          <span className="atl-anomaly__auto is-exhausted">
            {isZh ? `自动重试 ${AUTO_RETRY_MAX} 次都没成` : `Gave up after ${AUTO_RETRY_MAX} tries`}
          </span>
        )}

        {!waiting && !autoHere && repeat && (
          <span className="atl-anomaly__meta">
            {repeat}{clock(seenAt) ? ` · ${clock(seenAt)}` : ''}
          </span>
        )}
        {stopped && clock(entry.timestamp) && <span className="atl-anomaly__meta">{clock(entry.timestamp)}</span>}

        {stuckRequest && (
          <button
            type="button"
            className="atl-anomaly__btn atl-anomaly__btn--retry"
            title={isZh ? '这一轮里有上游不接受的内容, 原样重试不会好。回到这一轮开始前, 把你的原话再发一次' : 'This turn contains something the provider rejects; retrying as-is will not help. Rewind this turn and resend your message'}
            onClick={() => { cancelAutoRetry(sessionId); window.dispatchEvent(new CustomEvent('neox:redo-last-turn')); }}
          >
            {isZh ? '从上一条消息重来' : 'Redo this turn'}
          </button>
        )}
        {byok === 'key' && (
          <button type="button" className="atl-anomaly__btn atl-anomaly__btn--retry" onClick={openProvidersSettings}>
            {isZh ? '检查 Key' : 'Check key'}
          </button>
        )}
        {byok === 'quota' && (
          <>
            <button type="button" className="atl-anomaly__btn atl-anomaly__btn--retry" onClick={openModelPicker}>{isZh ? '换模型' : 'Switch model'}</button>
            <button type="button" className="atl-anomaly__btn" onClick={openProvidersSettings}>{isZh ? '换 Key' : 'Change key'}</button>
          </>
        )}
        {!reconnect && !stuckRequest && !byokBlocked && retryNow && (!stopped || continueMode) && (
          <button
            type="button"
            className="atl-anomaly__btn atl-anomaly__btn--retry"
            onClick={retryNow}
            title={continueMode
              ? (isZh ? '从断掉的那半截往下接着写, 不重新生成已经写好的部分' : 'Pick up where it stopped instead of regenerating')
              : undefined}
          >
            {continueMode ? (isZh ? '继续' : 'Continue') : (isZh ? '重试' : 'Retry')}
          </button>
        )}
        {dismiss && (
          <button type="button" className="atl-anomaly__btn" onClick={dismiss}>
            {isZh ? '关闭' : 'Dismiss'}
          </button>
        )}
        {!stopped && (
          <button
            type="button"
            className={`atl-anomaly__toggle${open ? ' is-open' : ''}`}
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            title={isZh ? (open ? '收起' : '展开详情') : (open ? 'Collapse' : 'Details')}
          >
            <IconChevronDown size={13} />
          </button>
        )}
      </div>

      {open && !stopped && (
        <div className="atl-anomaly__detail">
          <div className="atl-anomaly__full">{title}</div>
          {/* 标题被 translateError 换成我们的人话时, 上游自己那句必须在展开里留着 ——
              它常常是唯一说清"到底哪儿不对"的一句 (例: "Model grok-4.6 is not supported
              for format anthropic")。两者相同就不重复显示。 */}
          {rawTitle && rawTitle !== title && (
            <div className="atl-anomaly__full atl-anomaly__full--raw">{rawTitle}</div>
          )}
          {e.errorSuggestion && <div className="atl-anomaly__tip">{e.errorSuggestion}</div>}
          {(e.errorRequestId || e.errorCode) && (
            <div className="atl-anomaly__reqid">
              {e.errorCode && <>{isZh ? '错误代码' : 'Code'}: <code>{e.errorCode}</code>{e.errorRequestId ? ' · ' : ''}</>}
              {e.errorRequestId && <>{isZh ? '请求 ID' : 'Request ID'}: <code>{e.errorRequestId}</code></>}
            </div>
          )}
          <div className="atl-anomaly__detail-actions">
            <button
              type="button" className="atl-anomaly__btn"
              onClick={() => {
                const text = [e.errorCode, title, e.errorSuggestion, e.errorRequestId].filter(Boolean).join('\n');
                void navigator.clipboard?.writeText(text);
              }}
            >{isZh ? '复制详情' : 'Copy details'}</button>
            <button
              type="button" className="atl-anomaly__btn"
              onClick={() => { try { window.dispatchEvent(new CustomEvent('neox:error-feedback', { detail: { code: e.errorCode, message: title, requestId: e.errorRequestId } })); } catch { /* ignore */ } }}
            >{isZh ? '反馈' : 'Report'}</button>
          </div>
        </div>
      )}
    </div>
  );
};

export const TurnAnomalyDock: React.FC<{
  entries: TimelineEntry[];
  sessionId?: string | null;
  onDismiss?: (entryId: string) => void;
  onRetry?: () => void;
  /** 从断点续写 —— canContinue 为真时它取代「重试」成为主动作 (含自动重试)。 */
  onContinue?: () => void;
  canContinue?: boolean;
}> = ({ entries, sessionId = null, onDismiss, onRetry, onContinue, canContinue }) => {
  const { isZh } = useI18n();
  /* 本地收起 —— 工具失败关掉只是"这条我看过了", timeline 里的记录不动。 */
  const [hidden, setHidden] = React.useState<ReadonlySet<string>>(() => new Set());
  const [foldOpen, setFoldOpen] = React.useState(false);
  const visible = React.useMemo(
    () => (entries ?? []).filter((e) => !hidden.has(e.id)),
    [entries, hidden],
  );
  /* 「需要你看一眼的」排前面 (runner_error / 已停止 / 重连), 工具失败排后面。
   *   折叠态只露前两条, 所以顺序决定了露出来的是哪两条 —— 会自动重试、带「继续」按钮的
   *   那种必须在上面, 一屏工具失败把它挤下去就等于没提示。同类之间保持时间线原序。 */
  const ordered = React.useMemo(() => {
    const hot = visible.filter((e) => e.type !== 'tool_error');
    const cold = visible.filter((e) => e.type === 'tool_error');
    return [...hot, ...cold];
  }, [visible]);

  const handleDismiss = React.useCallback((entryId: string) => {
    setHidden((prev) => new Set(prev).add(entryId));
    const target = (entries ?? []).find((e) => e.id === entryId);
    /* runner_error / 「已停止」本来就不落盘, 直接抹掉; 工具失败只收起。 */
    if (target && target.type !== 'tool_error') onDismiss?.(entryId);
  }, [entries, onDismiss]);

  const dismissAll = React.useCallback(() => {
    cancelAutoRetry(sessionId);
    setHidden((prev) => {
      const next = new Set(prev);
      for (const e of entries ?? []) next.add(e.id);
      return next;
    });
    for (const e of entries ?? []) {
      if (e.type !== 'tool_error') onDismiss?.(e.id);
    }
  }, [entries, onDismiss, sessionId]);
  if (ordered.length === 0) return null;

  const folded = ordered.length > MAX_INLINE_ROWS;
  const restCount = ordered.length - MAX_INLINE_ROWS;

  return (
    <div
      className={`atl-anomaly${folded ? ' is-folded' : ''}${folded && foldOpen ? ' is-expanded' : ''}`}
      role="status"
      aria-live="polite"
    >
      {folded && (
        <div className="atl-anomaly__summary">
          <span className="atl-anomaly__icon" aria-hidden><IconAlert size={13} /></span>
          <span className="atl-anomaly__text">
            {isZh ? `${ordered.length} 条异常` : `${ordered.length} issues`}
            {/* 跟计数之间的气口由 CSS 的 margin-left 给 (见 .atl-anomaly__summary .atl-anomaly__meta) */}
            {!foldOpen && (
              <span className="atl-anomaly__meta">
                {isZh ? ` · 另 ${restCount} 条` : ` · ${restCount} more`}
              </span>
            )}
          </span>
          <button type="button" className="atl-anomaly__btn" onClick={dismissAll}>
            {isZh ? '全部关闭' : 'Dismiss all'}
          </button>
          <button
            type="button"
            className={`atl-anomaly__toggle${foldOpen ? ' is-open' : ''}`}
            onClick={() => setFoldOpen((v) => !v)}
            aria-expanded={foldOpen}
            title={isZh ? (foldOpen ? '收起' : '全部展开') : (foldOpen ? 'Collapse' : 'Show all')}
          >
            <IconChevronDown size={13} />
          </button>
        </div>
      )}
      <div className="atl-anomaly__list">
        {ordered.map((e) => (
          <AnomalyRow
            key={e.id}
            entry={e}
            sessionId={sessionId}
            onDismiss={handleDismiss}
            onRetry={onRetry}
            onContinue={onContinue}
            canContinue={canContinue}
          />
        ))}
      </div>
    </div>
  );
};

export default TurnAnomalyDock;
