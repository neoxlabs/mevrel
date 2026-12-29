import React, { useEffect, useState } from 'react';
import { cronToHuman } from '../../../modules/agent-timeline/cronHuman';
import { errorLabel, type AutomationJob as Job } from '../../automations/automationListState';
import { useAutomationList } from '../../automations/useAutomationList';
import './AutomationsSection.css';


const base = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() || p;

function ago(ms: number, zh: boolean): string {
  const m = Math.round((Date.now() - ms) / 60000);
  if (m < 1) return zh ? '刚刚' : 'just now';
  if (m < 60) return zh ? `${m} 分钟前` : `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return zh ? `${h} 小时前` : `${h}h ago`;
  return zh ? `${Math.round(h / 24)} 天前` : `${Math.round(h / 24)}d ago`;
}

export const AutomationsSection: React.FC<{ zh: boolean }> = ({ zh }) => {
  const { jobs, load, change, loadFailed, actionFailed, busy } = useAutomationList();
  const [confirm, setConfirm] = useState<string | null>(null);

  useEffect(() => { void load(); }, [load]);

  const remove = async (j: Job) => {
    if (confirm !== JSON.stringify([j.root, j.id])) { setConfirm(JSON.stringify([j.root, j.id])); return; }
    setConfirm(null);
    await change(j, 'delete');
  };


  return (
    <section className="sk3-auto">
      <div className="sk3-auto__head">
        <span className="sk3-auto__title">{zh ? '自动化' : 'Automations'}</span>
        <span className="sk3-auto__count">{jobs?.length ?? '—'}</span>
        <span className="sk3-auto__hint">{zh ? '跟 Agent 说「每周五下午 5 点帮我…」就会建一条; Mevrel 开着时到点自动跑' : 'Ask "every Friday at 5pm, …" to create one; runs while Mevrel is open'}</span>
      </div>
      {(loadFailed || actionFailed) && <div role="alert" className="sk3-auto__empty">
        {actionFailed && errorLabel(actionFailed, zh)} {loadFailed && errorLabel('list', zh)}
        {loadFailed && <button type="button" onClick={() => void load()}>{zh ? '重新读取' : 'Retry'}</button>}
      </div>}
      {jobs === null && !loadFailed && <div role="status" className="sk3-auto__empty neox-text-shimmer">{zh ? '正在读取…' : 'Loading…'}</div>}
      {!loadFailed && jobs?.length === 0 && <div className="sk3-auto__empty">{zh ? '还没有自动化' : 'No automations yet'}</div>}
      {jobs?.map((j) => {
        const key = JSON.stringify([j.root, j.id]);
        return (
          <div key={key} className="sk3-auto__row">
            <span className="sk3-auto__clock" aria-hidden>
              <svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.5" /><path d="M8 4.6V8l2.4 1.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
            </span>
            <div className="sk3-auto__main">
              <div className="sk3-auto__when">{j.recurring ? cronToHuman(j.cron, zh) : (zh ? `一次 · ${cronToHuman(j.cron, zh)}` : `Once · ${cronToHuman(j.cron, zh)}`)}</div>
              <div className="sk3-auto__what" title={j.prompt}>{j.prompt}</div>
              <div className="sk3-auto__meta">
                {base(j.root)}{j.lastFiredAt ? (zh ? ` · 上次 ${ago(j.lastFiredAt, zh)}` : ` · last ${ago(j.lastFiredAt, zh)}`) : (zh ? ' · 还没跑过' : ' · not run yet')}
              </div>
            </div>
            <button type="button" className={`sk3-auto__del${confirm === key ? ' is-confirm' : ''}`} disabled={busy} onClick={() => void remove(j)} onBlur={() => setConfirm(null)}>
              {confirm === key ? (zh ? '确认删除' : 'Confirm') : (zh ? '删除' : 'Delete')}
            </button>
          </div>
        );
      })}
    </section>
  );
};

export default AutomationsSection;
