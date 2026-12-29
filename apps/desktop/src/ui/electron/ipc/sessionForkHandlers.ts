/**
 * session:fork —— 从时间线上某条消息开新会话 (V-27)。切点怎么算、搬什么见 services/sessionFork.ts。
 *
 * 新会话跟原会话同一个工作目录 / 模式 / 任务文件夹 / 最近用的模型 / 审批模式, 名字 = 原名 + 后缀
 * (后缀由界面按语言给)。原会话不动。云端会话的历史在服务端, 本地分不了, 明确报不支持。
 */
import { ipcMain } from './ipcMainBridged.js';
import { getDatabase } from '@mevrel/platform/platform/database.js';
import type { Session } from '../../shared/ipc.js';
import type { ProjectManager } from '../context/ProjectManager.js';
import { makeBridgeResolver } from './scopeResolvers.js';
import { remoteSessions } from '../remoteSessions.js';
import { bridgeLog } from '../mobile-bridge/log.js';
import { applySessionFork, forkedSessionName, planSessionFork, type ForkSqlDb } from '../services/sessionFork.js';

interface SessionStoreForFork {
  loadSession(sessionId: string, opts?: { full?: boolean }): Promise<Session | null>;
  createSession(input: { sessionId: string; workspacePath: string; modelId: string; name?: string; agentMode?: 'work' | 'code' }): Promise<Session>;
  deleteSession(sessionId: string): Promise<void>;
}

export type SessionForkResult =
  | { ok: true; session: Session; messages: number; entries: number }
  | { ok: false; reason: 'cloud-session' | 'image-session' | 'not-found' | 'anchor-not-found' | 'history-mismatch' | 'failed'; message?: string };

const newSessionId = () => `session-${Date.now()}-${Math.random().toString(16).slice(2)}`;

/** 会话级设置跟着走 (这些列不在 createSession 的入参里) */
function copySessionSettings(sourceId: string, targetId: string): void {
  const db = getDatabase();
  try {
    const chatMode = db.getSessionChatMode(sourceId);
    if (chatMode != null) db.setSessionChatMode(targetId, chatMode);
    const taskDir = db.getSessionTaskDir(sourceId);
    if (taskDir) db.setSessionTaskDir(targetId, taskDir);
    const chatModel = db.getSessionChatModel(sourceId);
    if (chatModel) db.setSessionChatModel(targetId, chatModel.providerId, chatModel.model);
    const approval = db.getSessionApprovalMode(sourceId);
    if (approval) db.setSessionApprovalMode(targetId, approval);
  } catch (err: any) {
    /* 设置没跟上不影响历史, 用默认值继续 */
    bridgeLog('session:fork', `copy settings failed: ${err?.message ?? err}`);
  }
}

export function registerSessionForkIpcHandlers(options: {
  projectManager: ProjectManager;
  sessionStore: SessionStoreForFork;
  sessionsCache: Map<string, Session>;
}): void {
  const { projectManager, sessionStore, sessionsCache } = options;
  const bridgeOf = makeBridgeResolver(projectManager);

  /* opts.name: 界面上显示的原会话名 (库里的技术默认名「New Chat - …」界面会反解成人话, 新名字跟界面显示的走) */
  ipcMain.handle('session:fork', async (event, sourceId: string, anchorEntryId: string, opts?: { nameSuffix?: string; name?: string }): Promise<SessionForkResult> => {
    if (remoteSessions().has(sourceId)) return { ok: false, reason: 'cloud-session' };
    const db = getDatabase();
    const src = db.getSession(sourceId);
    if (!src) return { ok: false, reason: 'not-found' };
    if (src.kind === 'image') return { ok: false, reason: 'image-session' };

    const raw = db.getRawDb() as unknown as ForkSqlDb;
    const planned = planSessionFork(raw, sourceId, String(anchorEntryId || ''));
    if (!planned.ok) return { ok: false, reason: planned.reason };

    const targetId = newSessionId();
    const agentMode = src.agentMode === 'work' || src.agentMode === 'code' ? src.agentMode : undefined;
    const baseName = (typeof opts?.name === 'string' && opts.name.trim() ? opts.name.trim() : String(src.name || '')).slice(0, 200);
    try {
      await sessionStore.createSession({
        sessionId: targetId,
        workspacePath: src.workspacePath || '',
        modelId: src.modelId || '',
        name: forkedSessionName(baseName, opts?.nameSuffix || '(分叉)'),
        agentMode,
      });
    } catch (err: any) {
      return { ok: false, reason: 'failed', message: err?.message ?? String(err) };
    }

    let copied: { messages: number; entries: number };
    try {
      copied = applySessionFork(raw, planned.plan, targetId);
    } catch (err: any) {
      /* 搬一半不留: 事务已回滚, 再把刚建的空会话删掉, 侧栏不多出一条空线 */
      try { await sessionStore.deleteSession(targetId); } catch { /* ignore */ }
      bridgeLog('session:fork', `copy failed: ${err?.message ?? err}`);
      return { ok: false, reason: 'failed', message: err?.message ?? String(err) };
    }
    copySessionSettings(sourceId, targetId);

    const session = await sessionStore.loadSession(targetId);
    if (!session) return { ok: false, reason: 'failed' };
    sessionsCache.set(targetId, session);
    try { bridgeOf(event).setCurrentSessionId(targetId); } catch { /* 没有窗口作用域 (极简版) 也照样能用 */ }
    bridgeLog('session:fork', `${sourceId.slice(0, 24)} → ${targetId.slice(0, 24)} messages=${copied.messages} entries=${copied.entries} after=${planned.plan.userMessagesAfter}`);
    try {
      const { notifyDesktopSessionsChanged } = await import('../mobile-bridge/index.js');
      notifyDesktopSessionsChanged();
    } catch { /* ignore */ }
    return { ok: true, session, ...copied };
  });
}
