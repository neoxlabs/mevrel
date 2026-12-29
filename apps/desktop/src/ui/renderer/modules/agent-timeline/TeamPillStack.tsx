/**
 * 输入框团队药丸的图标位 (I-12): 一摞叠放的成员 logo + 在跑的人数。
 * logo 裸放不套框 (只垫一圈跟胶囊同色的底, 叠起来分得清); 状态是 logo 右下角一颗点; 排队的是一颗虚线圈。
 */
import React from 'react';
import type { TeamBoardSnapshot } from '../../state/teamBoardStore';
import { AgentBrandLogo } from './components/AgentBrandLogo';
import { AgentGlyph } from './dock/DockPopList';
import { pillStack } from './teamPillModel';
import './team-pill-stack.css';

export const TeamPillStack: React.FC<{ board: TeamBoardSnapshot; isZh: boolean }> = ({ board, isZh }) => {
  const { items, live, queued } = pillStack(board);
  const n = items.length;
  return (
    <span className="nx-tb-stack nx-tps" title={live ? (isZh ? `${live} 个在跑` : `${live} running`) : undefined}>
      <span className="nx-tps-logos">
        {items.map((s, i) => (
          <span key={s.key} className={`nx-tb-av nx-tps-av is-${s.dot}`} style={{ zIndex: n - i + 1 }}>
            {/* 12-04: 单色剪影 —— 彩色方块 logo 叠在头像圆里是「图标 + 底色」两层 */}
            <AgentBrandLogo model={s.model} size={12} mono fallback={<AgentGlyph />} />
          </span>
        ))}
        {queued > 0 && n < 4 && <span className="nx-tb-av nx-tps-av is-q" />}
      </span>
      {live > 0 && <span className="nx-tps-n" key={live}>{live}</span>}
    </span>
  );
};
