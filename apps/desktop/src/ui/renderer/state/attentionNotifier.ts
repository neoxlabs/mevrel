import { ingestMemberAttention, memberLabel, type SubAgentAttentionEvent } from './memberAttention';
import { maybeNotifyAttention, NOTIFY_SESSION_TAG_PREFIX } from './notifyStore';
import { defaultIsZh } from '../hooks/useI18n';

export interface AttentionNotice {
  /** 去抖用的事由 */
  key: string;
  sessionId: string;
  title: string;
  body: string;
}

const clip = (s: string, n = 90): string => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** 审批卡那一行要干的事 (通知里一句话): 命令 / 文件名 / 工具名 */
function approvalWhat(data: { toolName?: string; args?: Record<string, unknown> }): string {
  const a = (data.args ?? {}) as Record<string, unknown>;
  const cmd = [a.command, a.code, a.cmd].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  if (cmd) return clip(cmd, 80);
  const file = [a.file_path, a.filePath, a.path].find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  if (file) return file.split(/[\\/]/).pop() || file;
  return String(data.toolName ?? '').replace(/^mcp__/, '').replace(/_/g, ' ').trim();
}

/**
 * 一条流事件要不要弹通知、弹什么 (纯函数, 单测钉住)。
 * newlyWaiting: 这条 sub_agent 事件让某个成员「刚」停在交互提示上 (由 memberAttention 判出来)。
 */
export function noticeForStreamEvent(data: any, isZh: boolean, newlyWaiting?: { agentId: string; name: string; prompt: string } | null): AttentionNotice | null {
  const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
  if (!sessionId) return null;
  switch (data?.type) {
    case 'approval_needed': {
      const who = typeof data.agent?.name === 'string' && data.agent.name.trim() ? data.agent.name.trim() : '';
      const what = approvalWhat(data);
      return {
        key: `approval:${sessionId}`,
        sessionId,
        title: who ? (isZh ? `${who} 需要你确认` : `${who} needs your approval`) : (isZh ? '需要你确认' : 'Needs your approval'),
        body: what,
      };
    }
    case 'ask_user_needed': {
      const q = Array.isArray(data.questions) ? data.questions.find((x: any) => typeof x?.question === 'string')?.question : '';
      return { key: `ask:${sessionId}`, sessionId, title: isZh ? '在问你' : 'Has a question', body: clip(String(q ?? '')) };
    }
    case 'sub_agent': {
      if (newlyWaiting) {
        return {
          key: `waiting:${sessionId}:${newlyWaiting.agentId}`,
          sessionId,
          title: isZh ? `${newlyWaiting.name} 在等你回应` : `${newlyWaiting.name} is waiting for you`,
          body: clip(newlyWaiting.prompt),
        };
      }
      /* 被停掉的 (用户自己点的 / 看门狗) 不弹: 用户点停时人就在; 看门狗那条会进下一轮主 agent 的汇报 */
      if (data.action !== 'done' || data.background !== true || data.status === 'aborted') return null;
      const name = memberLabel(data);
      const failed = data.status === 'failed';
      return {
        key: `member:${sessionId}:${data.agentId}`,
        sessionId,
        title: failed ? (isZh ? `${name} 没做成` : `${name} didn't finish`) : (isZh ? `${name} 完成了` : `${name} finished`),
        body: clip(String(data.description ?? '')),
      };
    }
    default:
      return null;
  }
}

/** 点了带会话 tag 的通知 → 打开那条会话 (运行时选中 + 外壳切回对话页 + 收起设置, 都挂在 neox:select-session 上) */
export function openSessionFromNotifyTag(tag: unknown): boolean {
  if (typeof tag !== 'string' || !tag.startsWith(NOTIFY_SESSION_TAG_PREFIX)) return false;
  const sessionId = tag.slice(NOTIFY_SESSION_TAG_PREFIX.length);
  if (!sessionId) return false;
  try { window.dispatchEvent(new CustomEvent('neox:select-session', { detail: { sessionId } })); } catch { /* ignore */ }
  return true;
}

let installed = false;

/** 装一次 (NeoxRuntimeBridge 挂载时), 重复调用无副作用。返回卸载函数 (测试 / 热更新用)。 */
export function installAttentionNotifier(): () => void {
  if (installed || typeof window === 'undefined') return () => {};
  const api = (window as unknown as {
    neox?: {
      onStream?: (cb: (data: any) => void) => (() => void) | void;
      onNotifyClicked?: (cb: (tag: string) => void) => (() => void) | void;
    };
  }).neox;
  if (typeof api?.onStream !== 'function') return () => {};
  installed = true;
  const offStream = api.onStream((data: any) => {
    try {
      let newlyWaiting = null;
      if (data?.type === 'sub_agent' && typeof data.sessionId === 'string') {
        newlyWaiting = ingestMemberAttention(data.sessionId, data as SubAgentAttentionEvent);
      }
      const notice = noticeForStreamEvent(data, defaultIsZh(), newlyWaiting);
      if (notice) maybeNotifyAttention(notice);
    } catch (e) {
      console.warn('[attentionNotifier]', e);
    }
  });
  const offClick = api.onNotifyClicked?.((tag) => { openSessionFromNotifyTag(tag); });
  return () => {
    installed = false;
    try { if (typeof offStream === 'function') offStream(); } catch { /* ignore */ }
    try { if (typeof offClick === 'function') offClick(); } catch { /* ignore */ }
  };
}
