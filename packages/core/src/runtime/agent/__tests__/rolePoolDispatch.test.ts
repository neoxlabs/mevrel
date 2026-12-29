/* 11-29 动态调配: agent(role) 没点名模型 → 宿主登记的成员池现挑一个 (本机 Agent / Neox 模型); 池子报错就原样回给统筹 */
import { describe, it, expect, afterEach } from 'vitest';
import { createAgentTool } from '../agentTool.js';
import { registerExternalExecutor, __resetExternalExecutorsForTest } from '../externalAgents.js';
import { registerRolePoolPicker } from '../../teamBoard/rolePool.js';

function makeTool() {
  let n = 0;
  return createAgentTool({
    orchestrator: {} as never,
    providerId: 'p1',
    modelName: 'main-model',
    permissionManager: {} as never,
    allTools: [],
    workDir: '/tmp',
    sessionId: 'team-pool-test',
    getParentMemory: () => ({}) as never,
    backgroundManager: {
      register: (agentId: string) => ({ agentId: agentId || `a${++n}`, abortController: new AbortController() }),
    } as never,
    resolveModelAlias: () => null,
  } as never);
}

afterEach(() => { registerRolePoolPicker(null); __resetExternalExecutorsForTest(); });

describe('角色成员池', () => {
  it('挑中本机 Agent: 交给它跑, 回话里写挑了谁、为什么', async () => {
    const seen: string[] = [];
    registerExternalExecutor({
      id: 'codex', name: 'Codex', aliases: ['codex'], available: () => true,
      run: () => new Promise(() => { /* 不收尾 */ }),
    });
    registerRolePoolPicker((role) => { seen.push(role); return { model: 'codex', note: '剩 62%' }; });
    const out = await (makeTool().function as (a: unknown) => Promise<string>)({ prompt: '加登录接口', description: '登录', role: '实现' });
    expect(seen).toEqual(['实现']);
    expect(out).toContain('实现 → Codex (剩 62%)');
  });

  it('池子说都用不了: 报错原样回去, 不悄悄继承统筹的模型', async () => {
    registerRolePoolPicker(() => ({ error: '「实现」的成员现在都用不了: Codex 没登录。' }));
    const out = await (makeTool().function as (a: unknown) => Promise<string>)({ prompt: 'x', description: 'x', role: '实现' });
    expect(out).toBe('[ERROR] 「实现」的成员现在都用不了: Codex 没登录。');
  });

  it('点名了 model 就不问池子', async () => {
    let asked = false;
    registerRolePoolPicker(() => { asked = true; return null; });
    await (makeTool().function as (a: unknown) => Promise<string>)({ prompt: 'x', description: 'x', role: '实现', model: 'nope' }).catch(() => '');
    expect(asked).toBe(false);
  });
});
