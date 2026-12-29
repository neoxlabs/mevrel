/**
 * V-23: 窗口不在前台时, 一轮结束 / 要你确认 / 在问你 / 后台成员收尾 / 外部成员停在提示上 → 系统通知,
 * 点通知回到那条会话; 通知设置里的开关 (总开关 / 系统通知 / 声音) 说了算。
 * V-18: 外部成员停在提示上 → 主线「在等你回应」那一行 (memberAttention) 挂上 / 撤掉。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { noticeForStreamEvent, installAttentionNotifier, openSessionFromNotifyTag } from '../attentionNotifier';
import { getMembersWaiting, _resetMemberAttentionForTest } from '../memberAttention';
import { maybeNotifyTaskComplete, notifySessionTag } from '../notifyStore';

type Cfg = { enabled?: boolean; systemNotification?: boolean; sound?: string };
let focused = false;
let streamCb: ((d: any) => void) | null = null;
let clickCb: ((tag: string) => void) | null = null;
let api: any;
let dispatched: Array<{ type: string; detail: any }> = [];

function setCfg(c: Cfg) {
  const store: Record<string, string> = {
    'neox.notify-config-v1': JSON.stringify({ enabled: true, systemNotification: true, sound: 'default', quietHours: { enabled: false, start: '22:30', end: '07:30' }, ...c }),
  };
  (globalThis as any).localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v; } };
}

let uninstall: () => void = () => {};
beforeEach(() => {
  focused = false;
  dispatched = [];
  _resetMemberAttentionForTest();
  api = {
    notifyShow: vi.fn(async () => ({ ok: true })),
    playSound: vi.fn(),
    getSession: vi.fn(async () => ({ name: '修登录页' })),
    onStream: (cb: any) => { streamCb = cb; return () => { streamCb = null; }; },
    onNotifyClicked: (cb: any) => { clickCb = cb; return () => { clickCb = null; }; },
  };
  (globalThis as any).window = { neox: api, dispatchEvent: (e: any) => { dispatched.push({ type: e.type, detail: e.detail }); return true; } };
  (globalThis as any).document = { hasFocus: () => focused, documentElement: { lang: 'zh-CN' } };
  setCfg({});
  uninstall = installAttentionNotifier();
});
afterEach(() => {
  uninstall();
  delete (globalThis as any).window;
  delete (globalThis as any).document;
  delete (globalThis as any).localStorage;
});

let n = 0;
/* 每条用不同的会话, 避开同一事由 500ms 去抖 */
const sid = () => `session-${++n}`;

describe('通知文案 (纯函数)', () => {
  it('子 agent 冒上来的审批: 标出是谁 + 要干什么', () => {
    const r = noticeForStreamEvent({ type: 'approval_needed', sessionId: 's', toolName: 'execute_shell', args: { command: 'rm -rf build' }, agent: { id: 'Agent-2', name: 'Code' } }, true);
    expect(r).toMatchObject({ sessionId: 's', title: 'Code 需要你确认', body: 'rm -rf build' });
    expect(noticeForStreamEvent({ type: 'approval_needed', sessionId: 's', toolName: 'write_file', args: { file_path: '/a/b/login.ts' } }, true))
      .toMatchObject({ title: '需要你确认', body: 'login.ts' });
  });

  it('提问 / 后台成员收尾 / 前台成员不弹 / 被停的不弹', () => {
    expect(noticeForStreamEvent({ type: 'ask_user_needed', sessionId: 's', questions: [{ question: '用哪个数据库?' }] }, true))
      .toMatchObject({ title: '在问你', body: '用哪个数据库?' });
    const done = { type: 'sub_agent', sessionId: 's', action: 'done', agentId: 'Codex-1', model: 'codex', description: '修登录页', background: true };
    expect(noticeForStreamEvent({ ...done, status: 'completed' }, true)).toMatchObject({ title: 'Codex 完成了', body: '修登录页' });
    expect(noticeForStreamEvent({ ...done, status: 'failed' }, true)).toMatchObject({ title: 'Codex 没做成' });
    expect(noticeForStreamEvent({ ...done, status: 'aborted' }, true)).toBeNull();
    expect(noticeForStreamEvent({ ...done, status: 'completed', background: undefined }, true)).toBeNull();
    expect(noticeForStreamEvent({ ...done, action: 'updated', status: 'running' }, true)).toBeNull();
  });
});

describe('系统通知 (窗口不在前台, 尊重通知设置)', () => {
  it('要你确认: 弹, 带会话 tag (点了回到这条会话), 横幅静音、声音另放', () => {
    const s = sid();
    streamCb!({ type: 'approval_needed', sessionId: s, toolName: 'execute_shell', args: { command: 'npm publish' }, agent: { id: 'A', name: 'Shell' } });
    expect(api.notifyShow).toHaveBeenCalledWith({ title: 'Shell 需要你确认', body: 'npm publish', silent: true, tag: `session:${s}` });
    expect(api.playSound).toHaveBeenCalledWith('default');
  });

  it('窗口在前台不弹', () => {
    focused = true;
    streamCb!({ type: 'ask_user_needed', sessionId: sid(), questions: [{ question: '?' }] });
    expect(api.notifyShow).not.toHaveBeenCalled();
  });

  it('总开关关了什么都不做; 只关系统通知还会出声', () => {
    setCfg({ enabled: false });
    streamCb!({ type: 'ask_user_needed', sessionId: sid(), questions: [{ question: '?' }] });
    expect(api.notifyShow).not.toHaveBeenCalled();
    expect(api.playSound).not.toHaveBeenCalled();
    setCfg({ systemNotification: false });
    streamCb!({ type: 'ask_user_needed', sessionId: sid(), questions: [{ question: '?' }] });
    expect(api.notifyShow).not.toHaveBeenCalled();
    expect(api.playSound).toHaveBeenCalledTimes(1);
  });

  it('后台成员完成 / 没做成都弹', () => {
    const s = sid();
    streamCb!({ type: 'sub_agent', sessionId: s, action: 'done', status: 'failed', agentId: 'Codex-1', model: 'codex', description: '跑测试', background: true });
    expect(api.notifyShow).toHaveBeenCalledWith(expect.objectContaining({ title: 'Codex 没做成', tag: `session:${s}` }));
  });

  it('一轮结束: 带会话 tag; 没跑成的标「没做成」', async () => {
    maybeNotifyTaskComplete({ sessionId: 'session-x' });
    await new Promise((r) => setTimeout(r, 0));
    expect(api.notifyShow).toHaveBeenLastCalledWith({ title: '任务完成', body: '「修登录页」已就绪', silent: true, tag: 'session:session-x' });
    await new Promise((r) => setTimeout(r, 520));
    maybeNotifyTaskComplete({ sessionId: 'session-y', failed: true });
    await new Promise((r) => setTimeout(r, 0));
    expect(api.notifyShow).toHaveBeenLastCalledWith(expect.objectContaining({ title: '没做成', tag: 'session:session-y' }));
  });
});

describe('外部成员停在交互提示上', () => {
  it('挂上: 主线出现一行 + 弹一次通知; 同一句不重复; 又动了 / 收尾就撤', () => {
    const s = sid();
    const ev = { type: 'sub_agent', sessionId: s, action: 'updated', status: 'running', agentId: 'Codex-1', model: 'codex' };
    streamCb!({ ...ev, awaitingInput: 'Open this URL in your browser to log in' });
    expect(getMembersWaiting(s)).toEqual([expect.objectContaining({ agentId: 'Codex-1', name: 'Codex', model: 'codex', prompt: 'Open this URL in your browser to log in' })]);
    expect(api.notifyShow).toHaveBeenCalledTimes(1);
    expect(api.notifyShow).toHaveBeenCalledWith(expect.objectContaining({ title: 'Codex 在等你回应', tag: `session:${s}` }));
    streamCb!({ ...ev, awaitingInput: 'Open this URL in your browser to log in' });
    expect(api.notifyShow).toHaveBeenCalledTimes(1);
    streamCb!({ ...ev });
    expect(getMembersWaiting(s)).toEqual([]);
    streamCb!({ ...ev, awaitingInput: 'Continue? (y/n)' });
    streamCb!({ ...ev, action: 'done', status: 'failed', awaitingInput: undefined });
    expect(getMembersWaiting(s)).toEqual([]);
  });
});

describe('点通知回到会话', () => {
  it('session: 前缀的 tag → neox:select-session; 别的 tag (Pilot 群) 不管', () => {
    expect(notifySessionTag('session-9')).toBe('session:session-9');
    clickCb!('session:session-9');
    expect(dispatched).toEqual([{ type: 'neox:select-session', detail: { sessionId: 'session-9' } }]);
    expect(openSessionFromNotifyTag('grp-1')).toBe(false);
    expect(dispatched).toHaveLength(1);
  });
});
