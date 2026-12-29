import React, { useEffect, useMemo, useRef, useState } from 'react';
import { cronToHuman } from '../../modules/agent-timeline/cronHuman';
import { ToolPageHeader, ToolButton } from '../../components/ToolPage';
import { Switch } from '../../components/settings-base/Switch';
import { useI18n } from '../../hooks/useI18n';
import clockArt from '../../media/clay/act-clock.webp';
import { nextRunMs } from './nextRun';
import { errorLabel, type AutomationJob as Job } from './automationListState';
import { useAutomationList } from './useAutomationList';
import './automations-page.css';

type Filter = 'all' | 'triage' | 'on' | 'paused';

const TRIAGE_STORAGE_KEY = 'neox-auto-triage-acked-v1';

function loadAckedRuns(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(TRIAGE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveAckedRuns(map: Record<string, number>): void {
  try { window.localStorage.setItem(TRIAGE_STORAGE_KEY, JSON.stringify(map)); } catch { /* ignore */ }
}

const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

function ago(ms: number, zh: boolean): string {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return zh ? '刚刚' : 'just now';
  if (m < 60) return zh ? `${m} 分钟前` : `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return zh ? `${h} 小时前` : `${h}h ago`;
  return zh ? `${Math.round(h / 24)} 天前` : `${Math.round(h / 24)}d ago`;
}

/* 「今天 17:00 / 明天 09:00 / 周五 17:00 / 12月20日 09:00」 */
function when(ms: number, zh: boolean): string {
  const d = new Date(ms);
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day0 = new Date(); day0.setHours(0, 0, 0, 0);
  const diff = Math.floor((d.getTime() - day0.getTime()) / 86_400_000);
  if (diff === 0) return zh ? `今天 ${hm}` : `Today ${hm}`;
  if (diff === 1) return zh ? `明天 ${hm}` : `Tomorrow ${hm}`;
  if (diff < 7) return `${(zh ? ['周日', '周一', '周二', '周三', '周四', '周五', '周六'] : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])[d.getDay()]} ${hm}`;
  return zh ? `${d.getMonth() + 1}月${d.getDate()}日 ${hm}` : `${d.getMonth() + 1}/${d.getDate()} ${hm}`;
}

interface Props {
  onClose?: () => void;
  /** 新建: 开新任务 + 输入框填好开头 */
  onNew: (text: string) => void;
  onOpenSession: (id: string) => void;
}

export const AutomationsPage: React.FC<Props> = ({ onClose, onNew, onOpenSession }) => {
  const { isZh: zh } = useI18n();
  const { jobs, loadFailed, actionFailed, busy, load, change } = useAutomationList();
  const [filter, setFilter] = useState<Filter>('all');
  const [confirm, setConfirm] = useState<string | null>(null);
  const [ackedRuns, setAckedRuns] = useState<Record<string, number>>(() => loadAckedRuns());

  const acknowledgeRun = (j: Job) => {
    const key = `${j.root}::${j.id}`;
    const next = { ...ackedRuns, [key]: j.lastFiredAt ?? Date.now() };
    setAckedRuns(next);
    saveAckedRuns(next);
  };

  useEffect(() => {
    void load();
    /* 到点跑完 lastFiredAt 会变, 停在这页也要跟上 */
    const t = window.setInterval(() => { void load(); }, 30_000);
    const onFocus = () => { void load(); };
    window.addEventListener('focus', onFocus);
    return () => { window.clearInterval(t); window.removeEventListener('focus', onFocus); };
  }, [load]);

  const rows = useMemo(() => (jobs ?? [])
    .map((j) => ({ j, next: j.paused ? null : nextRunMs(j.cron) }))
    /* 启用的按下次时间排在前, 暂停的沉底 */
    .sort((a, b) => (a.next ?? Infinity) - (b.next ?? Infinity)), [jobs]);
  const onCount = rows.filter((r) => !r.j.paused).length;
  const triageCount = rows.filter((r) => {
    if (!r.j.lastFiredAt) return false;
    const ackedAt = ackedRuns[`${r.j.root}::${r.j.id}`] ?? 0;
    return r.j.lastFiredAt > ackedAt;
  }).length;
  const shown = rows.filter((r) => {
    if (filter === 'all') return true;
    if (filter === 'triage') {
      if (!r.j.lastFiredAt) return false;
      return r.j.lastFiredAt > (ackedRuns[`${r.j.root}::${r.j.id}`] ?? 0);
    }
    return filter === 'on' ? !r.j.paused : !!r.j.paused;
  });

  const confirmTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(confirmTimer.current), []);
  const remove = (j: Job) => {
    const key = JSON.stringify([j.root, j.id]);
    clearTimeout(confirmTimer.current);
    if (confirm !== key) {
      setConfirm(key);
      confirmTimer.current = setTimeout(() => setConfirm(null), 3000);
      return;
    }
    setConfirm(null);
    void change(j, 'delete');
  };

  const examples = zh
    ? ['每天 9:00 总结昨天的提交', '工作日 18:00 汇总今天的进度', '每周五 17:00 出周报']
    : ['Every day at 9:00, summarize yesterday’s commits', 'Weekdays at 18:00, wrap up today', 'Fridays at 17:00, write the weekly report'];
  const prefix = zh ? '定时任务：' : 'Scheduled task: ';

  return (
    <div className="nx-auto tp-page">
      <div className="nx-auto__inner">
        <ToolPageHeader
          icon={clockArt}
          title={zh ? '定时任务' : 'Scheduled tasks'}
          desc={zh ? '到点自动交给 Agent 去做 · Mevrel 开着时运行' : 'Hands work to the agent on schedule · runs while Mevrel is open'}
          onBack={onClose}
          zh={zh}
          actions={<ToolButton primary onClick={() => onNew(prefix)}>{zh ? '＋ 新建' : '＋ New'}</ToolButton>}
        />

        {(loadFailed || actionFailed) && (
          <div role="alert" className="nx-auto__feedback">
            {actionFailed && <span>{errorLabel(actionFailed, zh)}</span>}
            {loadFailed && <span>{errorLabel('list', zh)} {jobs != null && (zh ? '显示的是上次读取的列表。' : 'Showing the last loaded list.')}</span>}
            {loadFailed && <ToolButton onClick={() => void load()}>{zh ? '重新读取' : 'Retry'}</ToolButton>}
          </div>
        )}
        {jobs === null && !loadFailed && <div role="status" className="nx-auto__feedback">{zh ? '正在读取定时任务…' : 'Loading scheduled tasks…'}</div>}
        {jobs !== null && jobs.length > 0 && (
          <div className="nx-auto__bar">
            <div className="nx-auto__seg" role="tablist">
              {([
                ['all', zh ? '全部' : 'All', rows.length],
                ['triage', zh ? '待审阅' : 'Triage', triageCount],
                ['on', zh ? '启用' : 'On', onCount],
                ['paused', zh ? '已暂停' : 'Paused', rows.length - onCount],
              ] as const).map(([k, label, n]) => (
                <button key={k} type="button" role="tab" aria-selected={filter === k} className={`nx-auto__seg-item${filter === k ? ' is-active' : ''}`} onClick={() => { setFilter(k); setConfirm(null); }}>
                  {label}<em>{n}</em>
                </button>
              ))}
            </div>
          </div>
        )}

        {!loadFailed && jobs !== null && jobs.length === 0 && (
          <div className="nx-auto__empty">
            <div className="nx-auto__empty-ico" aria-hidden="true">
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12.5" r="8.25" stroke="var(--nx-ico-ink, currentColor)" strokeWidth="1.45" />
                <path d="M9.75 2.4h4.5M12 2.4v1.85" stroke="var(--nx-ico-ink, currentColor)" strokeWidth="1.45" />
                <path d="M12 8.25v4.25l3.1 1.95" stroke="var(--nx-ico-manual, #2563eb)" strokeWidth="1.65" />
                <circle cx="12" cy="12.5" r="0.85" fill="var(--nx-ico-manual, #2563eb)" />
              </svg>
            </div>
            <b>{zh ? '还没有定时任务' : 'No scheduled tasks yet'}</b>
            <p className="nx-auto__empty-sub">
              {zh ? '选择下方常用模板一键创建，或点击右上角「＋ 新建」自定义周期' : 'Pick a template below or click + New above to set your own schedule'}
            </p>
            <div className="nx-auto__examples">
              {examples.map((e) => (
                <button key={e} type="button" onClick={() => onNew(prefix + e)}>
                  <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
                    <path d="M8 3.5v9M3.5 8h9" />
                  </svg>
                  <span>{e}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {!loadFailed && !!jobs?.length && !shown.length && (
          <div role="status" className="nx-auto__empty">{filter === 'triage'
            ? (zh ? '收件箱已清空，没有待审阅的自动化执行结果' : 'Inbox clear — no unreviewed automation runs')
            : filter === 'paused'
            ? (zh ? '没有已暂停的任务' : 'No paused tasks')
            : (zh ? '没有启用的任务' : 'No enabled tasks')}</div>
        )}
        {shown.length > 0 && (
          <div className="nx-auto__list">
            {shown.map(({ j, next }) => {
              const key = JSON.stringify([j.root, j.id]);
              return (
                <div key={key} className={`nx-auto__row${j.paused ? ' is-paused' : ''}`}>
                  <div className="nx-auto__when">
                    <span className="nx-auto__rule">{cronToHuman(j.cron, zh)}{!j.recurring && <em>{zh ? '一次' : 'once'}</em>}</span>
                    <span className="nx-auto__next">
                      {j.paused ? (zh ? '已暂停' : 'Paused') : next ? (zh ? `下次 ${when(next, zh)}` : `Next ${when(next, zh)}`) : '—'}
                    </span>
                  </div>
                  <div className="nx-auto__main">
                    <div className="nx-auto__what" title={j.prompt}>{j.prompt}</div>
                    <div className="nx-auto__meta">
                      <span>{base(j.root)}</span>
                      <span>{j.lastFiredAt ? (zh ? `上次 ${ago(j.lastFiredAt, zh)}` : `Last ${ago(j.lastFiredAt, zh)}`) : (zh ? '还没跑过' : 'Not run yet')}</span>
                    </div>
                  </div>
                  <div className="nx-auto__acts">
                    {j.lastFiredAt && j.lastFiredAt > (ackedRuns[`${j.root}::${j.id}`] ?? 0) && (
                      <button
                        type="button"
                        className="nx-auto__icon"
                        title={zh ? '标为已审阅' : 'Mark triaged'}
                        aria-label={zh ? '标为已审阅' : 'Mark triaged'}
                        onClick={() => acknowledgeRun(j)}
                      >
                        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8.5 6.5 12 13 4.5" /></svg>
                      </button>
                    )}
                    <button
                      type="button"
                      className="nx-auto__icon"
                      title={zh ? '立即复跑' : 'Run now'}
                      aria-label={zh ? '立即复跑' : 'Run now'}
                      onClick={() => onNew(j.prompt)}
                    >
                      <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true"><path d="M4.5 3.2 12.5 8l-8 4.8V3.2Z" /></svg>
                    </button>
                    {j.sessionId && (
                      <button type="button" className="nx-auto__icon" title={zh ? '打开会话' : 'Open chat'} aria-label={zh ? '打开会话' : 'Open chat'} onClick={() => onOpenSession(j.sessionId!)}>
                        <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 3h4v4M13 3 7.5 8.5M12 9.5V13H3V4h3.5" /></svg>
                      </button>
                    )}
                    <button
                      type="button"
                      className={`nx-auto__icon nx-auto__del${confirm === key ? ' is-confirm' : ''}`}
                      title={zh ? '删除' : 'Delete'}
                      aria-label={confirm === key ? (zh ? '确认删除' : 'Confirm deletion') : (zh ? '删除' : 'Delete')}
                      disabled={busy}
                      onBlur={() => setConfirm(null)}
                      onClick={() => { void remove(j); }}
                    >
                      {confirm === key
                        ? <span>{zh ? '确认删除' : 'Delete?'}</span>
                        : <svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" /></svg>}
                    </button>
                    <Switch checked={!j.paused} disabled={busy} onChange={(on) => { setConfirm(null); void change(j, on ? 'resume' : 'pause'); }} aria-label={zh ? '启用' : 'Enabled'} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default AutomationsPage;
