/**
 * 交接行 / 换人行 / 额度提醒行 (I-05) —— 成员卡上下的一行: 两个 logo + 箭头 + 一句短话, 不是卡片。
 * 数据来自团队看板 (toolCards/directorHandoff.ts 推出来), 看板没加载 / 推不出就不画。
 */
import React from 'react';
import { useI18n } from '../../../hooks/useI18n';
import { getSessionActiveContext } from '../../../../state/sessionStore';
import { useTeamBoard } from '../../../state/teamBoardStore';
import { AgentBrandLogo } from '../components/AgentBrandLogo';
import { prettyModel } from '../prettyModel';
import { HANDOFF_LABEL, handoffInto, handoffRoles, quotaAfter, type HandoffLine } from '../toolCards/directorHandoff';
import './director-handoff.css';

const Who: React.FC<{ model: string; zh: boolean }> = ({ model, zh }) => (
  <>
    <AgentBrandLogo model={model} size={14} className="nx-ho-logo" fallback={<i className="nx-ho-logo is-blank" aria-hidden />} />
    <span className="nx-ho-who">{prettyModel(model, zh, true)}</span>
  </>
);

export const HandoffRow: React.FC<{ line: HandoffLine }> = ({ line }) => {
  const { isZh: zh } = useI18n();
  const label = HANDOFF_LABEL[line.kind];
  return (
    <div className={`nx-ho is-${line.kind}`} title={handoffRoles(line, zh) || undefined}>
      <Who model={line.from} zh={zh} />
      {line.to && (
        <>
          <svg className="nx-ho-arrow" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M3 8h10M9.5 4.5 13 8l-3.5 3.5" />
          </svg>
          <Who model={line.to} zh={zh} />
        </>
      )}
      <span className="nx-ho-why">{zh ? label.zh : label.en}</span>
    </div>
  );
};

/** 成员卡的上方 (before: 它接的谁) / 下方 (after: 额度到线还没人接) */
export const DirectorHandoffLine: React.FC<{ memberId?: string; at: 'before' | 'after' }> = ({ memberId, at }) => {
  const sessionId = (React.useContext(getSessionActiveContext()) as { id?: string } | null)?.id ?? null;
  const board = useTeamBoard(memberId ? sessionId : null);
  const line = React.useMemo(() => {
    if (!memberId || !board) return null;
    return at === 'before' ? handoffInto(memberId, board.members) : quotaAfter(memberId, board.members);
  }, [memberId, board, at]);
  /* key 跟着这一行说的事: 额度到线 → 换人这种切换会重挂, 淡入新的一行 */
  return line ? <HandoffRow key={`${line.kind}:${line.from}:${line.to ?? ''}`} line={line} /> : null;
};
