import { describe, it, expect } from 'vitest';
import { dropMember, editRole, freshByAgent, maxOf, memberState, moveMember, moveRole, newRoleName, runningOf, type Roster } from '../directorRosterModel';
import type { AccountOption } from '../directorConfigModel';

const agents = [{ id: 'codex', name: 'Codex', available: true }, { id: 'claude_code', name: 'Claude Code', available: false }];
const opt = (p: Partial<AccountOption>): AccountOption => ({ id: 'x', hub: 'codex', name: 'Codex', plan: '', left: null, off: null, low: false, ...p });
const roster: Roster = { updatedAt: 0, roles: [{ name: '实现', members: [{ use: 'codex' }, { use: 'deepseek-flash' }], by: 'agent', at: 1 }] };

describe('分工图', () => {
  it('上限: 本机 Agent 默认 2, Neox 模型默认 4, 写了就用写的', () => {
    expect(maxOf({ use: 'codex' }, agents)).toBe(2);
    expect(maxOf({ use: 'deepseek-flash' }, agents)).toBe(4);
    expect(maxOf({ use: 'codex', max: 3 }, agents)).toBe(3);
  });
  it('成员状态: 没装 / 取能派的账号里那个的剩余 / Neox 模型不看额度', () => {
    expect(memberState('claude_code', [], agents).off).toBe('未安装');
    expect(memberState('codex', [opt({ off: '没登录' }), opt({ left: 62 })], agents)).toMatchObject({ left: 62, off: null, local: true });
    expect(memberState('deepseek-flash', [], agents)).toMatchObject({ local: false, off: null });
  });
  it('改一行标成用户改的 (Agent 改过的亮光消失); 返回 null = 删掉', () => {
    const next = editRole(roster, '实现', (r) => ({ ...r, duty: '写代码' }));
    expect(next.roles[0]).toMatchObject({ duty: '写代码', by: 'user' });
    expect(freshByAgent(roster.roles[0], 2)).toBe(true);
    expect(freshByAgent(next.roles[0])).toBe(false);
    expect(editRole(roster, '实现', () => null).roles).toEqual([]);
  });
  it('拖成员: 同角色换顺序; 拖到别的角色是挪过去; 目标里已有就只删原来的', () => {
    const r: Roster = { updatedAt: 0, roles: [
      { name: 'A', members: [{ use: 'a' }, { use: 'b' }, { use: 'c' }] },
      { name: 'B', members: [{ use: 'x' }, { use: 'b' }] },
    ] };
    const uses = (x: Roster, n: string) => x.roles.find((y) => y.name === n)!.members.map((m) => m.use);
    expect(uses(dropMember(r, { role: 'A', use: 'a' }, { role: 'A', index: 3 }), 'A')).toEqual(['b', 'c', 'a']);
    expect(uses(dropMember(r, { role: 'A', use: 'c' }, { role: 'A', index: 0 }), 'A')).toEqual(['c', 'a', 'b']);
    expect(dropMember(r, { role: 'A', use: 'b' }, { role: 'A', index: 2 })).toBe(r);
    const moved = dropMember(r, { role: 'A', use: 'a' }, { role: 'B', index: 1 });
    expect([uses(moved, 'A'), uses(moved, 'B')]).toEqual([['b', 'c'], ['x', 'a', 'b']]);
    const dup = dropMember(r, { role: 'A', use: 'b' }, { role: 'B', index: 0 });
    expect([uses(dup, 'A'), uses(dup, 'B')]).toEqual([['a', 'c'], ['x', 'b']]);
  });
  it('拖角色换位置', () => {
    const r: Roster = { updatedAt: 0, roles: ['p', 'q', 's'].map((name) => ({ name, members: [] })) };
    expect(moveRole(r, 's', 0).roles.map((x) => x.name)).toEqual(['s', 'p', 'q']);
    expect(moveRole(r, 'p', 3).roles.map((x) => x.name)).toEqual(['q', 's', 'p']);
    expect(moveRole(r, 'q', 1)).toBe(r);
  });
  it('换顺序到头不动; 新角色名不重复; 在跑计数', () => {
    expect(moveMember(roster.roles[0], 'deepseek-flash', -1).members.map((m) => m.use)).toEqual(['deepseek-flash', 'codex']);
    expect(moveMember(roster.roles[0], 'codex', -1)).toBe(roster.roles[0]);
    expect(newRoleName({ updatedAt: 0, roles: [{ name: '新角色', members: [] }] }, true)).toBe('新角色 2');
    expect(runningOf('codex', [{ use: 'codex' }, { use: 'codex' }, { use: 'x' }])).toBe(2);
  });
});
