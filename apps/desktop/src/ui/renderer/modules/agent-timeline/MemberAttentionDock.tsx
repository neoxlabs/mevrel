import React from 'react';
import { useI18n } from '../../hooks/useI18n';
import { AgentBrandLogo } from './components/AgentBrandLogo';
import { AgentGlyph } from './dock/DockPopList';
import { useMembersWaiting, dismissMemberAttention } from '../../state/memberAttention';
import { abortSubAgent } from '../../state/subAgentsStore';
import { openTeamMemberSurface } from '../../state/teamBoardStore';
import './member-attention.css';

export const ApprovalAsker: React.FC<{ agent?: { id: string; name?: string; model?: string } }> = ({ agent }) => {
  const { isZh } = useI18n();
  if (!agent) return null;
  const name = agent.name?.trim() || agent.id;
  return (
    <div className="nx-asker" title={isZh ? `${name} 在请求` : `Requested by ${name}`}>
      <AgentBrandLogo model={agent.model} size={13} fallback={<AgentGlyph />} className="nx-asker__logo" />
      <span className="nx-asker__name">{name}</span>
    </div>
  );
};

export const MemberWaitingDock: React.FC<{ sessionId: string | null | undefined; workDir?: string }> = ({ sessionId, workDir }) => {
  const { isZh } = useI18n();
  const waiting = useMembersWaiting(sessionId);
  if (!sessionId || waiting.length === 0) return null;
  return (
    <div className="atl-approve-dock">
      {waiting.map((m) => (
        <div key={m.agentId} className="atl-approve atl-approve--medium nx-member-wait" role="status" aria-live="polite">
          <div className="atl-approve__line">
            <AgentBrandLogo model={m.model} size={14} fallback={<AgentGlyph />} className="nx-member-wait__logo" />
            <span className="atl-approve__action">{isZh ? `${m.name} 在等你回应` : `${m.name} is waiting for you`}</span>
            <span className="atl-approve__cmd" title={m.prompt}>
              <span className="atl-approve__cmd-tail">{m.prompt}</span>
            </span>
            <span className="atl-approve__spacer" />
            <button
              type="button"
              className="atl-approve__btn"
              onClick={() => openTeamMemberSurface(sessionId, m.agentId, workDir)}
            >
              {isZh ? '看看' : 'View'}
            </button>
            <button
              type="button"
              className="atl-approve__btn atl-approve__btn--deny"
              onClick={() => { dismissMemberAttention(sessionId, m.agentId); void abortSubAgent(m.agentId); }}
            >
              {isZh ? '停掉' : 'Stop'}
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};
