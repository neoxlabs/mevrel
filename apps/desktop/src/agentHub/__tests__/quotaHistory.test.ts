import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dailyLast, dailyPeaks, recordBalanceSnapshot, recordQuotaSnapshot } from '../quotaHistory.js';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
let dir: string;
let file: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qh-')); file = path.join(dir, 'h.json'); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

describe('C-09 额度历史', () => {
  it('20 分钟内只记一笔, 但更高的数覆盖; 没数的不记', () => {
    const t = new Date(2026, 10, 27, 10, 0).getTime();
    recordQuotaSnapshot([{ agentId: 'codex', usedPercent: 10 }, { agentId: 'kimi_code', usedPercent: null }], t, file);
    recordQuotaSnapshot([{ agentId: 'codex', usedPercent: 8 }], t + 5 * MIN, file);
    const h = recordQuotaSnapshot([{ agentId: 'codex', usedPercent: 30 }], t + 10 * MIN, file);
    expect(h.codex).toEqual([[t, 30]]);
    expect(h.kimi_code).toBeUndefined();
    expect(recordQuotaSnapshot([{ agentId: 'codex', usedPercent: 31 }], t + 25 * MIN, file).codex).toHaveLength(2);
  });
  it('每天峰值, 旧 → 新, 没记录 null; 100 天前的丢掉 (面板能看 7 / 30 / 90 天)', () => {
    const now = new Date(2026, 10, 27, 18, 0).getTime();
    const pts: Array<[number, number]> = [[now - 2 * DAY, 40], [now - 2 * DAY + 60 * MIN, 55], [now, 12]];
    expect(dailyPeaks(pts, 7, now)).toEqual([null, null, null, null, 55, null, 12]);
    recordQuotaSnapshot([{ agentId: 'x', usedPercent: 5 }], now - 101 * DAY, file);
    expect(recordQuotaSnapshot([{ agentId: 'x', usedPercent: 6 }], now, file).x).toEqual([[now, 6]]);
  });
});

describe('余额历史 (余额跑道)', () => {
  it('20 分钟内只留最新一笔, 每天取最后一笔, 跟额度历史同一个文件不打架', () => {
    const t = new Date(2026, 10, 27, 10, 0).getTime();
    recordQuotaSnapshot([{ agentId: 'deepseek_harness', usedPercent: 40 }], t, file);
    recordBalanceSnapshot([{ agentId: 'deepseek_harness', amount: 12.4 }], t, file);
    const h = recordBalanceSnapshot([{ agentId: 'deepseek_harness', amount: 12.1 }], t + 5 * MIN, file);
    expect(h['$bal:deepseek_harness']).toEqual([[t, 12.1]]);
    expect(h.deepseek_harness).toEqual([[t, 40]]);
    const h2 = recordBalanceSnapshot([{ agentId: 'deepseek_harness', amount: 30 }], t + DAY, file);
    expect(dailyLast(h2['$bal:deepseek_harness'], 3, t + DAY)).toEqual([null, 12.1, 30]);
  });
});
