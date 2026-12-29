/** 11-27 账号页: WorkBuddy 积分 / 额度百分比从调用记录里数 */
import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { parseWorkbuddyQuotaLine, workbuddyQuota } from '../authModes.js';

const line = (at: number, credit: number, percent = 12) => JSON.stringify({ type: 'message', role: 'assistant', timestamp: at, providerData: { rawUsage: { credit, quota: { model: 'deepseek-v4.1-flash', percent, reset_at: '1795244266' } } } });

describe('WorkBuddy 额度', () => {
  it('一行: 这次扣的积分 + 官方百分比 + 重置时间 (秒转毫秒)', () => {
    expect(parseWorkbuddyQuotaLine(line(1000, 0.97))).toEqual({ at: 1000, credit: 0.97, percent: 12, resetAt: 1795244266000, model: 'deepseek-v4.1-flash' });
    expect(parseWorkbuddyQuotaLine('{"type":"message"}')).toBeNull();
  });
  it('5 小时 / 7 天分别累加; 百分比取最新一次', () => {
    const now = Date.now();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nx-wbq-'));
    fs.mkdirSync(path.join(dir, 'p'));
    fs.writeFileSync(path.join(dir, 'p', 's.jsonl'), [line(now - 3600_000, 1.5, 30), line(now - 2 * 86_400_000, 2, 10), line(now - 10 * 86_400_000, 9)].join('\n'));
    const q = workbuddyQuota([dir], now);
    expect(q.spent5h).toBe(1.5);
    expect(q.spent7d).toBe(3.5);
    expect(q.last?.percent).toBe(30);
  });
});

describe('C-13 WorkBuddy 签到 (客户端日志)', () => {
  it('取最后一条 fetchCheckinStatus success; 不是今天的不算', async () => {
    const { parseWorkbuddyCheckin } = await import('../authModes.js');
    const now = Date.parse('2026-11-27T14:30:00Z');
    const line = (ts: string, d: Record<string, unknown>) => JSON.stringify({ timestamp: ts, level: 'info', message: ['[Checkin] fetchCheckinStatus success', d] });
    const text = [line('2026-11-27T09:00:00Z', { today_checked_in: false, today_credit: 100, streak_days: 0 }), 'noise', line('2026-11-27T14:24:35Z', { today_checked_in: true, today_credit: 100, streak_days: 3 })].join('\n');
    expect(parseWorkbuddyCheckin(text, now)).toMatchObject({ checkedIn: true, credit: 100, streak: 3 });
    expect(parseWorkbuddyCheckin(line('2026-11-20T09:00:00Z', { today_credit: 100 }), now)).toBeNull();
  });
});
