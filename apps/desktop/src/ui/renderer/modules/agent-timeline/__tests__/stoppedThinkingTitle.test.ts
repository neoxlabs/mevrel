import { describe, expect, it } from 'vitest';
import { mapTimelineEntries } from '../mapTimeline';

const now = Date.now();
const entries = [
  { id: 'u1', type: 'user_message', detail: '只回一个字', timestamp: now - 9000 },
  { id: 't1', type: 'thinking', detail: '想一下', duration: 400, timestamp: now - 8800 },
  { id: 'a1', type: 'assistant_message', detail: '好', timestamp: now - 8000 },
  { id: 'u2', type: 'user_message', detail: '写长文', timestamp: now - 5000, turnStopped: true },
  { id: 't2', type: 'thinking', detail: 'Write ~200 字 article', duration: 600, timestamp: now - 4800 },
] as any[];

describe('没产出就被停的一轮 (12-03)', () => {
  it('最后一行思考写「思考 · 已停止」, 正常轮次不变', () => {
    const items = mapTimelineEntries(entries) as any[];
    const t2 = items.find((i) => i.id === 't2');
    const t1 = items.find((i) => i.id === 't1');
    expect(String(t2?.title ?? t2?.step?.title)).toMatch(/已停止|stopped/);
    expect(String(t1?.title ?? t1?.step?.title)).not.toMatch(/已停止|stopped/);
  });
});
