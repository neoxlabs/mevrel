/**
 * V-18: 子 agent 要审批 / 外部成员停在交互提示上 → 冒到主线, 标出是谁。
 *
 *   · 审批: 子 agent (前台 / 后台) 的审批落在父会话上 (approvalSessionStore 跟着 async 上下文走),
 *     事件带 agent { id, name, model }; 主 agent 自己的审批不带。用户答了回到同一个等待者。
 *   · 子 agent 不能 ask_user (工具表里压根没有) —— 提问只有主 agent 会发, 不存在「子 agent 问了没人答」。
 *   · 外部成员停住: setAwaitingInput 记到任务上, lifecycle updated 带 awaitingInput; 又动了 / 收尾就不带。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';

vi.mock('../../shell/backgroundTaskNotifier.js', () => ({
  getBackgroundTaskNotifier: () => ({ enqueueMessageForSession: () => {} }),
}));
vi.mock('../../agentThreadContext.js', () => ({
  getAgentThreadContext: () => ({ checkCanSpawnOrThrow: () => {} }),
}));
vi.mock('@mevrel/platform/platform/osNotifier.js', () => ({ sendOsNotification: vi.fn() }));
/* setupRuntimeBridgeCallbacks 顺带起的这几样跟审批无关, 换成空的 (不碰磁盘 / 不起定时器) */
vi.mock('../../services/serviceSnapshot.js', async (orig) => ({ ...(await orig<object>()), startServiceSnapshotTick: () => () => {} }));
vi.mock('../../shell/monitorRegistry.js', async (orig) => ({ ...(await orig<object>()), getMonitorRegistry: () => ({}), onMonitorsChanged: () => () => {} }));
vi.mock('../../shell/scheduledWakeupRegistry.js', async (orig) => ({ ...(await orig<object>()), restoreScheduledWakeups: () => {} }));

import { runInSubAgentSession, currentSubAgentAsker, currentSubAgentSessionId } from '../subAgentContext.js';
import { BackgroundAgentManager, lifecycleExtras } from '../backgroundAgent.js';
import { getAgentType, getAvailableAgentTypes, resolveAgentTools } from '../agentTypes.js';
import { setupRuntimeBridgeCallbacks, type PendingPermissionEntry } from '../../../server/services/runtimeBridgeSetup.js';
import { PermissionManager } from '@mevrel/kernel/core/permissions/index.js';

describe('子 agent 上下文: 记下是谁', () => {
  it('成员 id / 名字 / 模型; 主 agent 里是空的', () => {
    expect(currentSubAgentAsker()).toBeUndefined();
    runInSubAgentSession('Agent-2', () => {
      expect(currentSubAgentSessionId()).toBe('Agent-2');
      expect(currentSubAgentAsker()).toEqual({ id: 'Agent-2', name: 'Code', model: 'deepseek-v4.1-flash' });
    }, { name: 'Code', model: 'deepseek-v4.1-flash' });
    /* 不带 meta 也照旧能用 (shell 输出旁路只要 id) */
    runInSubAgentSession('Agent-3', () => expect(currentSubAgentAsker()).toEqual({ id: 'Agent-3' }));
  });

  it('后台成员: 派它的那一轮早结束了, 它后来要审批时上下文还在', async () => {
    const parent = new AsyncLocalStorage<string>();
    const seen = await new Promise<{ sid?: string; who?: string }>((resolve) => {
      parent.run('session-main', () => runInSubAgentSession('Codex-1', () => {
        setTimeout(() => resolve({ sid: parent.getStore(), who: currentSubAgentAsker()?.name }), 5);
      }, { name: 'Reviewer' }));
    });
    expect(seen).toEqual({ sid: 'session-main', who: 'Reviewer' });
  });
});

describe('审批冒到主线 (runtimeBridgeSetup 的审批回调)', () => {
  function setup() {
    const published: any[] = [];
    const bus = { publish: (e: any) => { published.push(e); } } as any;
    const approvalSessionStore = new AsyncLocalStorage<string>();
    const permissionManager = new PermissionManager();
    let handler: any;
    const origSet = permissionManager.setApprovalHandler.bind(permissionManager);
    permissionManager.setApprovalHandler = (h?: any) => { handler = h; origSet(h); };
    const pendingPermissions = new Map<string, PendingPermissionEntry>();
    const waiting: Array<{ sid: string; kind: string }> = [];
    const stop = setupRuntimeBridgeCallbacks({
      bus, activeSessions: new Set(['session-main', 'session-other']), approvalSessionStore, permissionManager, pendingPermissions,
      enterWaiting: (sid, kind) => { waiting.push({ sid, kind }); },
    });
    return { published, approvalSessionStore, handler: () => handler, pendingPermissions, waiting, stop };
  }
  const req = { toolName: 'execute_shell', toolCategory: 'execute', args: { command: 'rm -rf build' } } as any;

  it('子 agent 要审批: 发到父会话, 带上是哪个成员; 用户答了回到它那里', async () => {
    const s = setup();
    const answer = s.approvalSessionStore.run('session-main', () =>
      runInSubAgentSession('Agent-2', () => s.handler()(req), { name: 'Code', model: 'deepseek-v4.1-flash' }));
    await new Promise((r) => setTimeout(r, 0));
    const ev = s.published.find((e) => e.type === 'approval_needed');
    expect(ev.sessionId).toBe('session-main');
    expect(ev.data.agent).toEqual({ id: 'Agent-2', name: 'Code', model: 'deepseek-v4.1-flash' });
    expect(s.waiting).toEqual([{ sid: 'session-main', kind: 'approval' }]);
    /* 不会自己超时拒掉: 一直等到用户点 */
    const [[, pending]] = [...s.pendingPermissions.entries()];
    pending.resolve({ approved: true, remember: false });
    await expect(answer).resolves.toEqual({ approved: true, remember: false });
    s.stop();
  });

  it('主 agent 自己的审批不带成员', async () => {
    const s = setup();
    void s.approvalSessionStore.run('session-main', () => s.handler()(req));
    await new Promise((r) => setTimeout(r, 0));
    const ev = s.published.find((e) => e.type === 'approval_needed');
    expect(ev.sessionId).toBe('session-main');
    expect(ev.data.agent).toBeUndefined();
    s.stop();
  });
});

describe('子 agent 不会发提问', () => {
  it('所有内置类型的工具表里都没有 ask_user', () => {
    const tools = ['ask_user', 'readfile', 'execute_shell', 'write_file'].map((name) => ({ name, description: '', parameters: {} })) as any[];
    for (const t of getAvailableAgentTypes()) {
      expect(resolveAgentTools(tools, t).map((x) => x.name)).not.toContain('ask_user');
    }
    expect(resolveAgentTools(tools, getAgentType('general')).map((x) => x.name)).not.toContain('ask_user');
  });
});

describe('外部成员停在交互提示上', () => {
  let mgr: BackgroundAgentManager;
  const events: Array<{ kind: string; extras: ReturnType<typeof lifecycleExtras> }> = [];
  beforeEach(() => {
    events.length = 0;
    mgr = new BackgroundAgentManager({ onLifecycle: (kind, task) => events.push({ kind, extras: lifecycleExtras(task) }) });
  });

  it('挂上 → updated 带末行; 又动了 → 不带; 同一句不重复发', () => {
    mgr.register('Codex-1', '修登录页', 'p', 'session-main', undefined, { external: true, model: 'codex' });
    events.length = 0;
    mgr.setAwaitingInput('Codex-1', 'Open this URL in your browser to log in');
    mgr.setAwaitingInput('Codex-1', 'Open this URL in your browser to log in');
    expect(events).toEqual([{ kind: 'updated', extras: { awaitingInput: 'Open this URL in your browser to log in', background: true } }]);
    mgr.setAwaitingInput('Codex-1', null);
    expect(events.at(-1)).toEqual({ kind: 'updated', extras: { background: true } });
  });

  it('收尾了就不再说它在等; 收尾之后的报告直接忽略', () => {
    mgr.register('Codex-1', '修登录页', 'p', 'session-main', undefined, { external: true });
    mgr.setAwaitingInput('Codex-1', 'Continue? (y/n)');
    mgr.fail('Codex-1', 'stopped', 'user');
    expect(events.at(-1)?.extras.awaitingInput).toBeUndefined();
    const n = events.length;
    mgr.setAwaitingInput('Codex-1', 'Continue? (y/n)');
    expect(events.length).toBe(n);
  });

  it('前台同步的成员不算后台 (收尾不单独弹通知)', () => {
    mgr.register('Explore-1', '看看结构', 'p', 'session-main', undefined, { synchronous: true });
    mgr.emitProgress('Explore-1');
    expect(events.at(-1)?.extras.background).toBeUndefined();
  });
});
