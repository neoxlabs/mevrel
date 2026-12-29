/**
 * 11-28 晚 手机桥 hub.roster 的瘦身: 字段对、不带账号细节、套餐规则跟桌面界面一致。
 */
import { describe, it, expect } from 'vitest';
import { pageSessions, slimAgentDetail, slimRoster, tierOf } from '../mobileRoster.js';

describe('pageSessions (hub.sessions)', () => {
  const all = Array.from({ length: 45 }, (_, i) => ({ id: `s${i}`, title: `t${i}`, cwd: `/a/b/p${i % 3}`, lastAt: i, running: false }));
  it('分页 + 上限 100 + 目录只给项目名', () => {
    const p = pageSessions(all, 40, 30);
    expect(p.total).toBe(45);
    expect(p.items.map((x) => x.id)).toEqual(['s40', 's41', 's42', 's43', 's44']);
    expect(p.items[0].folder).toBe('p1');
    expect(pageSessions(all, 0, 999).items).toHaveLength(45);
    expect(pageSessions(all, -5, NaN).items).toHaveLength(30);
  });
});

describe('slimAgentDetail (hub.agent)', () => {
  it('窗口换成剩 %, 会话目录只给最后一段, 各最多 5 条', () => {
    const d = slimAgentDetail(
      'codex',
      { agentId: 'codex', usedPercent: 30, resetsAt: null, windows: [{ label: '5 小时', usedPercent: 30, resetsAt: 9 }, { label: '每周', usedPercent: 12.6, resetsAt: null, count: { used: 3, total: 10 } }], at: 1 },
      Array.from({ length: 7 }, (_, i) => ({ id: `s${i}`, title: `t${i}`, cwd: '/Users/me/AI/Neox', lastAt: i, running: i === 0 })),
      [{ at: 5, ok: false, durationMs: 1000, tokens: 20 }],
    );
    expect(d.windows).toEqual([{ label: '5 小时', leftPercent: 70, resetsAt: 9 }, { label: '每周', leftPercent: 87, resetsAt: null, count: { used: 3, total: 10 } }]);
    expect(d.sessions).toHaveLength(5);
    expect(d.sessions[0]).toEqual({ id: 's0', title: 't0', folder: 'Neox', lastAt: 0, running: true });
    expect(JSON.stringify(d)).not.toContain('/Users/me');
    expect(d.runs).toEqual([{ at: 5, ok: false, task: null, durationMs: 1000, tokens: 20 }]);
  });
});
import { planTier } from '../../ui/renderer/modules/surface/viewers/hubAcctModel';

const a = (id: string, label: string, extra: object = {}) => ({ id, name: id, installed: true, procs: 0, account: { kind: 'subscription', label }, settings: {}, ...extra });

describe('slimRoster', () => {
  it('剩 % / 余额 / 积分 / 没有 四种仪表; 套餐标签; 新版; 不参与派活', () => {
    const out = slimRoster(
      [a('codex', 'relay-h · api.relay-h.com'), a('deepseek_harness', 'DeepSeek 官方账号'), a('workbuddy', 'WorkBuddy 账号'), a('kimi_code', 'a6', { settings: { enabled: false } })],
      [
        { agentId: 'codex', plan: 'free', usedPercent: 14.4, resetsAt: null, windows: [], at: 1 },
        { agentId: 'deepseek_harness', usedPercent: null, resetsAt: null, windows: [], balance: { currency: 'CNY', amount: 0 }, at: 1 },
        { agentId: 'workbuddy', plan: '体验版', usedPercent: null, resetsAt: null, windows: [], credits: { remaining: 1991, total: 2000, unit: 'credit' }, at: 1 },
      ],
      { codex: { current: '0.144.5', latest: '0.172.0' } },
    );
    expect(out[0]).toEqual({ id: 'codex', name: 'codex', installed: true, running: 0, sub: 'Free', tier: 'free', gauge: { kind: 'left', percent: 86 }, enabled: true, update: { current: '0.144.5', latest: '0.172.0' } });
    expect(out[1].gauge).toEqual({ kind: 'money', currency: 'CNY', amount: 0 });
    expect(out[1].sub).toBe('DeepSeek 官方账号');
    expect(out[2]).toMatchObject({ sub: '体验版', tier: 'free', gauge: { kind: 'credits', remaining: 1991, total: 2000 } });
    expect(out[3]).toMatchObject({ gauge: { kind: 'none' }, enabled: false, tier: null });
    /* 不带账号细节 (域名在 label 第二段) */
    expect(JSON.stringify(out)).not.toContain('api.relay-h.com');
  });

  it('套餐规则跟桌面界面 planTier 一致', () => {
    for (const s of ['Free', '免费档', '体验版', 'Max 20×', 'Plus', 'GLM Coding Pro', 'Claude 订阅', 'ZCode Start Plan', 'relay-h', 'a6', 'Promax 中转']) {
      expect(tierOf(s)).toBe(planTier(s));
    }
  });
});
