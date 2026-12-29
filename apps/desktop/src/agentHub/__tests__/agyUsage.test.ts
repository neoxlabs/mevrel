/** O-07 反重力 /usage: 本机 agy 1.5.18 真录的回执 (num_turns 0, 不花额度) */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseAgyUsage } from '../liveQuota.js';

const real = readFileSync(new URL('./fixtures/agy-usage-1.5.18.json', import.meta.url), 'utf8');

describe('parseAgyUsage', () => {
  it('真录回执: 两组三个桶, 1970 重置 = 没开始', () => {
    const r = parseAgyUsage(`agy banner\n${real}`);
    expect(r?.ranTurn).toBe(false);
    expect(r?.buckets.map((b) => [b.id, b.usedPercent, b.windowMinutes])).toEqual([
      ['gemini-weekly', 0, 10_080], ['3p-weekly', 0, 10_080], ['3p-5h', 0, 300],
    ]);
    expect(r?.buckets[0].resetsAt).toBe(Date.parse('2026-12-04T13:31:56Z'));
    expect(r?.buckets[1].resetsAt).toBeNull();
    expect(r?.buckets[2].name).toBe('Claude and GPT models · 5h');
  });
  it('被当成提问跑了一轮 → ranTurn (之后不再问); 关掉的桶不算', () => {
    expect(parseAgyUsage(JSON.stringify({ status: 'SUCCESS', num_turns: 1, conversation_id: 'c1', response: 'hi' }))?.ranTurn).toBe(true);
    const j = { status: 'SUCCESS', num_turns: 0, conversation_id: '', command: { name: 'usage', data: { groups: [{ name: 'G', buckets: [{ id: 'a', remaining_fraction: 0.25, window: 'weekly' }, { id: 'b', remaining_fraction: 1, disabled: true }] }] } } };
    expect(parseAgyUsage(JSON.stringify(j))?.buckets).toEqual([{ id: 'a', group: 'G', name: 'G', usedPercent: 75, windowMinutes: 10_080, resetsAt: null }]);
    expect(parseAgyUsage('not json')).toBeNull();
  });
});
