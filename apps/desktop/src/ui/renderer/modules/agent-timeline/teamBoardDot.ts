/** 成员状态 → logo 右下角那颗点的颜色档 (团队药丸 / 团队面板 / 成员 Surface 共用) */
export type Dot = 'run' | 'ok' | 'stall' | 'err' | 'idle';

export function dotOf(status: string): Dot {
  if (status === 'running') return 'run';
  if (status === 'completed') return 'ok';
  if (status === 'stalled' || status === 'paused') return 'stall';
  if (status === 'failed' || status === 'interrupted') return 'err';
  return 'idle';
}
