import { describe, it, expect } from 'vitest';
import { mapTimelineEntriesToRows } from '../mapTimelineToRows';
import { buildTimelineRows } from '../timelineRows';

const completion = '<agent-completion>\n<agent-id>ClaudeCode-1</agent-id>\n<status>completed</status>\n<elapsed-seconds>46</elapsed-seconds>\n<summary>结论: 通过</summary>\n</agent-completion>\n<reply-language>用户用中文跟你说话 —— 给用户的汇报用中文。</reply-language>';

describe('完成回执不占行', () => {
  it('system-background-task 的 <agent-completion> 消息不生成行', () => {
    const entries = [
      { id: 'u1', type: 'user_message', detail: '做事', timestamp: 1 },
      { id: 'a1', type: 'assistant_message', detail: '派出去了', timestamp: 2 },
      { id: 'msg-msg-srv-1', type: 'user_message', detail: completion, title: 'User', messageSource: 'system-background-task', timestamp: 3 },
      { id: 'a2', type: 'assistant_message', detail: '审查通过', timestamp: 4 },
    ];
    const items = mapTimelineEntriesToRows(entries as never, '/r', { density: 'normal', sessionId: 'g', agentMode: 'code' } as never) as never;
    const rows = buildTimelineRows(items, false, new Set(), true, false, 'g') as Array<{ kind: string; message?: { id?: string; text?: string } }>;
    const msgs = rows.filter((r) => r.kind === 'message').map((r) => r.message?.text ?? '');
    expect(msgs.some((t) => t.includes('agent-completion'))).toBe(false);
    expect(msgs).toContain('审查通过');
  });
});
