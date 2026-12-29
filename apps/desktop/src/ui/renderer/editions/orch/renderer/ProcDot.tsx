/**
 * 进程状态点 (右卡页签 / 进程菜单 / 进程视图顶栏共用):
 *   跑着 = 蓝点带呼吸; 出错 = 红点 (悬停看原因); 已停 = 灰点; 空闲 = 不画。
 */
import React from 'react';
import { procError, procStatus } from './orchStore';

export const ProcDot: React.FC<{ id: string; zh: boolean; overrideRunning?: boolean }> = ({ id, zh, overrideRunning }) => {
  const s = overrideRunning ? 'running' : procStatus(id);
  if (s === 'idle') return null;
  const label = s === 'running' ? (zh ? '运行中' : 'Running') : s === 'error' ? (zh ? '出错' : 'Error') : (zh ? '已停' : 'Stopped');
  const title = s === 'error' ? `${label} · ${procError(id) ?? ''}`.replace(/ · $/, '') : label;
  return <span key={s} className={`orch-proc__dot is-${s}`} role="status" aria-label={label} title={title} />;
};
