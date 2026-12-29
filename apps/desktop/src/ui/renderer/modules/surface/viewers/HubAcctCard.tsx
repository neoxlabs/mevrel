import React from 'react';
import './hub-acct.css';

export type AcctQuota = {
  /** 主数字: 「99」「1,993」「¥0.58」 */
  value: string;
  unit?: string;
  /** 数字前的小字: 剩余 / 余额 / 积分 */
  caption: string;
  /** 剩余比例 0~100, 有就画细条 */
  left?: number | null;
  /** 细条右边: 几点重置 / 几号到期 */
  foot?: string;
  tone?: 'warn' | 'hot';
  err?: boolean;
  /** 悬停里的明细 (每个窗口 / 每个积分包) */
  detail?: string[];
};

export type AcctCardModel = {
  key: string;
  icon: { kind: 'avatar'; name: string } | { kind: 'logo'; src: string };
  name: string;
  /** 灰字行, 用 · 连 */
  meta: string[];
  quota: AcctQuota | null;
  /** quota 为空时额度行的那句灰字 */
  quotaHint?: string;
  off?: boolean;
};

const AV_HUES = [214, 188, 152, 32, 352, 268, 226];
const hueOf = (s: string) => AV_HUES[[...s].reduce((n, c) => n + c.charCodeAt(0), 0) % AV_HUES.length];

export const leftTone = (left: number | null | undefined): AcctQuota['tone'] =>
  left == null ? undefined : left < 5 ? 'hot' : left < 20 ? 'warn' : undefined;

const PLAIN_CAPTION = new Set(['剩余', 'Left', '余额', 'Balance']);

export const HubAcctCard: React.FC<{
  m: AcctCardModel;
  /** 右边动作槽 (固定在名字行右侧, 不换行) */
  actions?: React.ReactNode;
  selected?: boolean;
  onClick?: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  delay?: number;
}> = ({ m, actions, selected, onClick, onContextMenu, delay = 0 }) => {
  const q = m.quota;
  const left = q?.left == null ? null : Math.max(0, Math.min(100, q.left));
  const tip = [q ? `${q.caption} ${q.value}${q.unit ?? ''}` : m.quotaHint, q?.foot, ...(q?.detail ?? [])].filter(Boolean).join('\n');
  return (
    <div
      className={`nx-acard${selected ? ' is-on' : ''}${m.off ? ' is-off' : ''}${onClick ? ' is-click' : ''}`}
      style={{ animationDelay: `${delay}ms` }}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={onClick ? (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick(); } } : undefined}
      onContextMenu={onContextMenu}
    >
      {m.icon.kind === 'avatar'
        ? <i className="nx-acard-ic is-av" style={{ ['--av-h' as string]: String(hueOf(m.icon.name)) }} aria-hidden>{[...m.icon.name.trim()][0]?.toUpperCase() ?? '?'}</i>
        : <img className="nx-acard-ic" src={m.icon.src} alt="" draggable={false} />}
      <b className="nx-acard-name" title={m.name}>{m.name}</b>
      <span className="nx-acard-meta" title={m.meta.join(' · ')}>{m.meta.join(' · ')}</span>
      <div className="nx-acard-acts" onClick={(e) => e.stopPropagation()}>{actions}</div>
      <div className={`nx-acard-q${q?.tone ? ` is-${q.tone}` : ''}${q ? '' : ' is-none'}`} title={tip || undefined}>
        <span className="nx-acard-v">
          {/* 11-28 减字: 「剩余 / 余额」这种一看就懂的前缀不写 (悬停里有), 有信息量的 (「Pro 剩」) 照留 */}
          {q && !PLAIN_CAPTION.has(q.caption) && <small>{q.caption}</small>}
          <b className={q?.err ? 'is-err' : ''}>{q ? q.value : '—'}{q?.unit && <em>{q.unit}</em>}</b>
        </span>
        {/* 没有额度: 「—」后面直接一句为什么 (占细条的位置), 窄了也看得到 */}
        {q ? <>
          <i className="nx-acard-bar" aria-hidden>{left !== null && <b style={{ transform: `scaleX(${Math.max(0.015, left / 100)})` }} />}</i>
          <span className="nx-acard-foot">{q.foot ?? ''}</span>
        </> : <span className="nx-acard-hint">{m.quotaHint ?? ''}</span>}
      </div>
    </div>
  );
};

/** 只有额度那一行 (详情页概览的额度卡里用, 跟账号卡同一个样子) */
export const AcctQuotaLine: React.FC<{ q: AcctQuota }> = ({ q }) => {
  const left = q.left == null ? null : Math.max(0, Math.min(100, q.left));
  return (
    <div className={`nx-acard-q is-line${q.tone ? ` is-${q.tone}` : ''}`} title={[q.foot, ...(q.detail ?? [])].filter(Boolean).join('\n') || undefined}>
      <span className="nx-acard-v">{!PLAIN_CAPTION.has(q.caption) && <small>{q.caption}</small>}<b className={q.err ? 'is-err' : ''}>{q.value}{q.unit && <em>{q.unit}</em>}</b></span>
      <i className="nx-acard-bar" aria-hidden>{left !== null && <b style={{ transform: `scaleX(${Math.max(0.015, left / 100)})` }} />}</i>
      <span className="nx-acard-foot">{q.foot ?? ''}</span>
    </div>
  );
};

/** 卡片网格: 一列 / 两列 / 三列跟着宽度走, 每张卡同高 */
export const HubAcctGrid: React.FC<{ children: React.ReactNode }> = ({ children }) => <div className="nx-acards">{children}</div>;

export default HubAcctCard;
