import { describe, expect, it } from 'vitest';
import { detectSystemMessage, detectSystemMessages, isBusEventMessage } from '../cells/systemMessageParsers';

const RESTART = `<team-alert kind="restart">The app restarted while these members were working; they were stopped mid-task:
- Codex-1#2: 仓库路径：/tmp/neox-finance （git 仓库）。写 CLI — had not written files yet
- Pi-1#3 (报表): 写 reports.py — had written finance/reports.py
Their partial files are on disk as they left them.</team-alert>`;

describe('team-alert 是系统事件, 不是用户说的话 (11-15 用户: 「这明明不是用户说的」)', () => {
  it('restart: 认得出, 列出被打断的成员', () => {
    expect(isBusEventMessage(RESTART)).toBe(true);
    const hit = detectSystemMessage(RESTART);
    expect(hit?.kind).toBe('team_alert');
    if (hit?.kind !== 'team_alert') return;
    expect(hit.data.kind).toBe('restart');
    expect(hit.data.members.map((m) => m.id)).toEqual(['Codex-1#2', 'Pi-1#3']);
  });

  it('stall: 谁、多少分钟', () => {
    const hit = detectSystemMessage('<team-alert member="Agent-2">Agent-2 (写代码 · x) has had no activity for 7 min. It may be stuck.</team-alert>');
    expect(hit).toMatchObject({ kind: 'team_alert', data: { kind: 'stall', members: [{ id: 'Agent-2' }], idleMin: 7 } });
  });

  it('跟别的事件拼在一条消息里也拆得出来', () => {
    expect(detectSystemMessages(`${RESTART}\n<team-alert member="A">A has had no activity for 5 min.</team-alert>`)).toHaveLength(2);
  });
});
