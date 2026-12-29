/**
 * browserVisualBridge — 将运行时 Browser Visual 总线桥接到渲染进程 + 将活跃浏览器会话的实时思考流喂给 AI 光标气泡。
 *
 * 独立模块，避免 agentBridge.ts 触发文件大小基线棘轮。
 */
import { lazyElectron } from '../lazyElectron.js';
import {
  onBrowserVisual,
  publishBrowserVisual,
  type BrowserVisualEvent,
} from '@mevrel/platform/shared/computerPointerBus.js';

const BrowserWindow = lazyElectron<typeof import('electron').BrowserWindow>('BrowserWindow');

const activeBrowserSessions = new Map<string, { lastToolAt: number; buf: string; lastEmitAt: number }>();
const lastPermGuideAtBySession = new Map<string, number>();
let broadcastAttached = false;

const COMPUTER_PERM_ERROR_RE = /\b(not_trusted|accessibility_degraded|no_screen_recording)\b/;

/** 提取最新可读的思考短句（≤22字），忽略 1~2 词截断碎片，挂在 AI 光标旁边的磨砂思考胶囊上 */
function extractThinkingSnippet(raw: string): string {
  const cleaned = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[`*_#>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const clauses = cleaned.split(/[。！？!?\n；;]+/).map((s) => s.trim()).filter((s) => s.length >= 2);
  const tail = clauses.at(-1) ?? cleaned;
  const hasCjk = /[\u4e00-\u9fff]/.test(tail);
  if (hasCjk ? tail.length < 4 : tail.length < 10) return '';
  return tail.length > 22 ? `${tail.slice(0, 21)}…` : tail;
}

/** 由 AgentBridge.onRuntimeEvent 喂入：仅在当前会话确实在使用浏览器工具时，实时把模型思考片段推送到光标气泡 */
export function feedBrowserVisualThinking(sessionId: string, eventData: any): void {
  if (!eventData || typeof eventData !== 'object') return;
  const type = String(eventData.type || '');

  if (type === 'tool_call' || type === 'tool_call_start') {
    const name = String(eventData.name || eventData.tool || eventData.toolName || '');
    if (name.startsWith('browser_') || name === 'open_surface') {
      const prev = activeBrowserSessions.get(sessionId);
      activeBrowserSessions.set(sessionId, {
        lastToolAt: Date.now(),
        buf: '',
        lastEmitAt: prev?.lastEmitAt ?? 0,
      });
    }
    return;
  }

  if (type === 'tool_result' || type === 'tool_error') {
    const toolName = String(eventData.name || eventData.tool || eventData.toolName || '');
    if (process.platform === 'darwin' && (toolName.startsWith('computer_') || toolName === 'skydive_annotate')) {
      const rawText = typeof eventData.result === 'string'
        ? eventData.result
        : typeof eventData.error === 'string'
          ? eventData.error
          : JSON.stringify(eventData.result ?? eventData.output ?? '');
      const m = COMPUTER_PERM_ERROR_RE.exec(rawText);
      if (m) {
        const now = Date.now();
        const prev = lastPermGuideAtBySession.get(sessionId) ?? 0;
        if (now - prev > 60_000) {
          lastPermGuideAtBySession.set(sessionId, now);
          const reason = m[1];
          void (async () => {
            try {
              const [{ checkComputerUseAccess }, { broadcastComputerUsePermissionGuide }] = await Promise.all([
                import('../../../plugins/computerUseAccess.js'),
                import('../ipc/computerOverlayHandlers.js'),
              ]);
              const state = await checkComputerUseAccess();
              if (!state.usable || !state.screenRecording) {
                broadcastComputerUsePermissionGuide({ source: 'tool', reason, state });
              }
            } catch { /* ignore */ }
          })();
        }
      }
    }
    return;
  }

  if (type === 'turn_complete' || type === 'done' || type === 'error' || type === 'stopped' || type === 'aborted') {
    if (activeBrowserSessions.delete(sessionId)) {
      publishBrowserVisual({
        kind: 'status',
        ts: Date.now(),
        active: false,
        phase: 'idle',
        sessionId,
      });
    }
    return;
  }

  if (type === 'reasoning' || type === 'thinking') {
    const st = activeBrowserSessions.get(sessionId);
    if (!st) return;
    /* 超过 2 分钟无浏览器工具活动视为已切出浏览任务 */
    if (Date.now() - st.lastToolAt > 120_000) {
      activeBrowserSessions.delete(sessionId);
      return;
    }
    const delta = String(eventData.content ?? eventData.delta ?? eventData.text ?? '');
    if (!delta) return;
    st.buf = (st.buf + delta).slice(-240);
    const now = Date.now();
    if (now - st.lastEmitAt < 240) return;
    const snippet = extractThinkingSnippet(st.buf);
    if (!snippet) return;
    st.lastEmitAt = now;
    publishBrowserVisual({
      kind: 'thinking',
      ts: now,
      phase: 'thinking',
      label: snippet,
      thinking: snippet,
      active: true,
      sessionId,
    });
  }
}

/** 幂等挂接：把主进程 computerPointerBus 上的 BrowserVisualEvent 广播到所有存活的渲染窗口 */
export function attachBrowserVisualBroadcast(): void {
  if (broadcastAttached) return;
  broadcastAttached = true;
  onBrowserVisual((ev: BrowserVisualEvent) => {
    try {
      const wins = BrowserWindow.getAllWindows?.() ?? [];
      for (const win of wins) {
        if (!win || win.isDestroyed()) continue;
        const wc = win.webContents;
        if (!wc || wc.isDestroyed()) continue;
        wc.send('browser:visual-event', ev);
      }
    } catch { /* 非 Electron 或窗口正在销毁时静默 */ }
  });
}
