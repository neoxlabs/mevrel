import { describe, it, expect } from 'vitest';
import { buildScrubberTicks, compactTurnLabel, extractTurnMarkers } from '../TurnScrubber';
import type { Row } from '../timelineRows';

function userRow(id: string, text: string, timestamp?: string): Row {
  return {
    kind: 'message',
    message: {
      id,
      role: 'user',
      text,
      timestamp,
    },
  } as unknown as Row;
}

function assistantRow(id: string, text: string, timestamp?: string): Row {
  return {
    kind: 'message',
    message: {
      id,
      role: 'assistant',
      text,
      timestamp,
    },
  } as unknown as Row;
}

function activityRow(id: string, opCount: number): Row {
  return {
    kind: 'activity',
    id,
    rows: [],
    opCount,
    hasActive: false,
  } as unknown as Row;
}

describe('TurnScrubber extractTurnMarkers, buildScrubberTicks & compactTurnLabel', () => {
  it('extracts real user turns with row indices and ignores system envelopes / assistant rows', () => {
    const rows: Row[] = [
      userRow('u1', '第一轮：\n请帮我检查视频接触表', '05:15'),
      assistantRow('a1', '已完成检查'),
      userRow('sys1', '<agent-completion>subagent done</agent-completion>'),
      userRow('u2', '第二轮：继续测试 Browser Use v4 的 Shadow DOM 穿透和标框截图效果，确保全部按钮点击成功', '05:25'),
      assistantRow('a2', '已验证通过'),
    ];

    const markers = extractTurnMarkers(rows);
    expect(markers).toHaveLength(2);
    expect(markers[0]).toEqual({
      turnIndex: 0,
      rowIndex: 0,
      id: 'u1',
      label: '第一轮： 请帮我检查视频接触表',
      timestamp: '05:15',
    });
    expect(markers[1].turnIndex).toBe(1);
    expect(markers[1].rowIndex).toBe(3);
    expect(markers[1].label.endsWith('…')).toBe(true);
    expect(markers[1].label.length).toBeLessThanOrEqual(48);
  });

  it('builds graduated major + minor milestone ticks on short multi-step sessions', () => {
    const rows: Row[] = [
      userRow('u1', '第一轮提问', '05:10'),
      activityRow('act1', 3),
      assistantRow('a1', '第一轮结论', '05:11'),
      userRow('u2', '第二轮提问', '05:15'),
      activityRow('act2', 2),
      assistantRow('a2', '第二轮结论', '05:16'),
      userRow('u3', '第三轮提问', '05:20'),
      activityRow('act3', 4),
      assistantRow('a3', '第三轮结论', '05:25'),
    ];

    const ticks = buildScrubberTicks(rows, true);
    expect(ticks).toHaveLength(9);
    expect(ticks.filter((t) => t.kind === 'turn')).toHaveLength(3);
    expect(ticks.filter((t) => t.kind === 'milestone')).toHaveLength(6);
    expect(ticks[0].turnNumber).toBe(1);
    expect(ticks[2].meta).toBe('回复');
  });

  it('switches to clean user-turn-only ticks once a session has >= 8 turns', () => {
    const rows: Row[] = [];
    for (let i = 1; i <= 10; i++) {
      rows.push(userRow(`u${i}`, `第 ${i} 轮`));
      rows.push(assistantRow(`a${i}`, `回答 ${i}`));
    }
    const ticks = buildScrubberTicks(rows, true);
    expect(ticks).toHaveLength(10);
    expect(ticks.every((t) => t.kind === 'turn')).toBe(true);
  });

  it('compacts whitespace and falls back cleanly on empty text', () => {
    expect(compactTurnLabel('  hello\n\nworld  ')).toBe('hello world');
    expect(compactTurnLabel('   ')).toBe('—');
  });
});
