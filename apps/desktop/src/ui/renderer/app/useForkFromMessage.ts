/**
 * 「从这里分叉」(V-27) —— 时间线消息上点一下, 开一条新会话, 带上到这条消息所在那一轮为止的历史
 * (界面时间线 + 模型上下文两边一起, 切点算法见 electron/services/sessionFork.ts), 然后切过去。
 * 原会话不动。UserCell / AssistantTextCell 派发 neox:message:fork { entryId }。
 */
import { useEffect, useRef, type MutableRefObject } from 'react';
import type { Session } from '../../shared/ipc';
import { flushPendingWrites } from '../../state/timelineStore';
import { dispatchHint } from '../components/notifyEvents';
import { displaySessionName } from '../state/sessionDisplayName';
import { getGlobalLanguage } from '../hooks/useI18n';

type ForkReason = 'cloud-session' | 'image-session' | 'not-found' | 'anchor-not-found' | 'history-mismatch' | 'failed';
type ForkApi = {
  forkSession?: (sessionId: string, entryId: string, opts?: { nameSuffix?: string; name?: string }) =>
    Promise<{ ok: boolean; session?: Session; reason?: ForkReason }>;
};

/** 点的那一轮还在跑 = 锚点之后没有用户消息、会话正忙。那一轮没收尾, 分出去是半截 */
export function forkTargetsRunningTurn(
  entries: ReadonlyArray<{ id?: string; type?: string }>,
  anchorId: string,
  busy: boolean,
): boolean {
  if (!busy) return false;
  const idx = entries.findIndex((e) => e?.id === anchorId);
  if (idx < 0) return false;
  return !entries.slice(idx + 1).some((e) => e?.type === 'user_message');
}

export function forkFailureText(reason: ForkReason | undefined, zh: boolean): string {
  switch (reason) {
    case 'cloud-session': return zh ? '云端会话暂不支持分叉' : 'Cloud sessions can’t be forked yet';
    case 'image-session': return zh ? '图片会话不支持分叉' : 'Image sessions can’t be forked';
    case 'anchor-not-found': return zh ? '这条消息还没保存好，稍后再试' : 'This message isn’t saved yet, try again shortly';
    case 'history-mismatch': return zh ? '这段对话的记录对不上，没能分叉' : 'The history doesn’t line up, fork cancelled';
    default: return zh ? '分叉失败' : 'Fork failed';
  }
}

export function useForkFromMessage(deps: {
  activeSessionIdRef: MutableRefObject<string | null | undefined>;
  timelineMapRef: MutableRefObject<Map<string, Array<{ id?: string; type?: string }>>>;
  streamingBySessionRef: MutableRefObject<Map<string, boolean>>;
  sessions: Session[];
  selectSession: (id: string) => void;
}): void {
  const depsRef = useRef(deps);
  depsRef.current = deps;
  useEffect(() => {
    let inflight = false;
    const handler = (e: Event) => {
      const entryId = (e as CustomEvent<{ entryId?: string }> | undefined)?.detail?.entryId;
      const d = depsRef.current;
      const sid = d.activeSessionIdRef.current;
      if (!entryId || !sid || inflight) return;
      const zh = getGlobalLanguage() === 'zh';
      if (forkTargetsRunningTurn(d.timelineMapRef.current.get(sid) ?? [], entryId, d.streamingBySessionRef.current.get(sid) === true)) {
        dispatchHint(zh ? '这一轮还在进行，结束后再分叉' : 'This turn is still running, fork after it finishes', 'warning');
        return;
      }
      const api = window.neox as unknown as ForkApi;
      if (!api?.forkSession) { dispatchHint(forkFailureText('failed', zh), 'warning'); return; }
      const src = d.sessions.find((s) => s.id === sid);
      const base = displaySessionName(src?.name, src?.createdAt as number | undefined, zh);
      const suffix = zh ? '(分叉)' : '(fork)';
      inflight = true;
      void (async () => {
        try {
          /* 时间线是攒一会儿再落库的, 先刷盘 —— 主进程按库里的时间线找锚点 */
          await flushPendingWrites().catch(() => undefined);
          const r = await api.forkSession!(sid, entryId, { nameSuffix: suffix, name: base });
          if (!r?.ok || !r.session) { dispatchHint(forkFailureText(r?.reason, zh), 'warning'); return; }
          depsRef.current.selectSession(r.session.id);
        } catch (err) {
          console.error('[fork] failed:', err);
          dispatchHint(forkFailureText('failed', zh), 'warning');
        } finally {
          inflight = false;
        }
      })();
    };
    window.addEventListener('neox:message:fork', handler);
    return () => window.removeEventListener('neox:message:fork', handler);
  }, []);
}
