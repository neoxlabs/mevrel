/**
 * browserSurfaceAutoOpen — 当 Agent 调用 browser_run / browser_navigate / browser_replay 时，
 * 自动平滑展开右侧内嵌浏览器面板，实时观看 AI 光标操作与思考气泡（不强行弹窗）。
 *
 * 独立模块，避免 useStreamHandler.ts 触及文件大小基线棘轮。
 */

const BROWSER_AUTO_OPEN_TOOLS = new Set([
  'browser_run',
  'browser_navigate',
  'browser_replay',
  'browser_choose',
  'browser_click',
]);

const lastAutoOpenAtBySession = new Map<string, number>();

function extractInitialBrowserUrl(args: Record<string, any> | undefined): string {
  if (!args || typeof args !== 'object') return 'about:blank';
  if (typeof args.url === 'string' && args.url.trim()) return args.url.trim();
  if (Array.isArray(args.steps)) {
    for (const s of args.steps) {
      const u = s?.args?.url ?? s?.url;
      if (typeof u === 'string' && u.trim()) return u.trim();
    }
  }
  return 'about:blank';
}

function hostTitleOf(url: string): string {
  if (!url || url === 'about:blank') return 'Browser';
  try {
    return new URL(url).hostname || 'Browser';
  } catch {
    return 'Browser';
  }
}

/** 每次浏览器任务自动在右侧内嵌打开 Web Surface（同会话 1.2s 内去重防抖） */
export function maybeAutoOpenBrowserSurface(
  toolName: string,
  normalizedArgs: Record<string, any> | undefined,
  sessionId: string | null | undefined,
): void {
  if (!BROWSER_AUTO_OPEN_TOOLS.has(toolName)) return;
  const key = sessionId || '__default__';
  const now = Date.now();
  const prev = lastAutoOpenAtBySession.get(key) ?? 0;
  if (now - prev < 1200) return;
  lastAutoOpenAtBySession.set(key, now);
  const url = extractInitialBrowserUrl(normalizedArgs);
  window.dispatchEvent(new CustomEvent('neox:open-surface', {
    detail: {
      kind: 'web',
      source: { type: 'url', url },
      title: hostTitleOf(url),
      revealPanel: true,
      ...(sessionId ? { sessionId } : {}),
    },
  }));
}
