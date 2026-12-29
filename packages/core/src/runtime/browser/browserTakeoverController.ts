import type { BrowserContext, Page } from 'playwright-core';
import {
  publishBrowserVisual,
  type BrowserVisualRect,
} from '@mevrel/platform/shared/computerPointerBus.js';
import { AGENT_TAKEOVER_BANNER_SCRIPT, bannerSyncExpr } from './agentTakeoverBanner.js';
import { getBrowserSession } from './browserSession.js';
import { getBrowserManager } from './browserManager.js';
import { getActiveViewportSize } from './agentBrowserView.js';

/* Where the agent's cursor last was. A navigation builds a fresh banner, and without this the
 * cursor restarted at the dock on every page instead of staying where the agent left it. */
let lastCursor: { x: number; y: number } | null = null;

export interface CursorVisualMeta {
  action?: string;
  label?: string;
  rect?: BrowserVisualRect;
  phase?: 'move' | 'act' | 'thinking' | 'done';
  thinking?: string;
}

/**
 * One controller per owned context, shared by desktop and the CLI launcher.
 * BU-005: Removed 2s all-frame 15KB script injection heartbeat — relies on addInitScript +
 * lightweight state sync on actual navigation/session transitions, and skips injection while headless.
 * Always publishes live visual state to browserVisualBus so the embedded right-side AgentBrowserView
 * renders the same Antigravity-grade AI cursor, thinking badge, target rect & click ripple in headless mode!
 */
export async function installBrowserTakeover(context: BrowserContext, headless = false): Promise<void> {
  const session = getBrowserSession();
  const isHeadless = () => headless || getBrowserManager().isOwnedHeadless();
  let revision = 0;
  let disposed = false;
  /* Stopped or interrupted: the page is handed back and the pill goes until the agent acts again. */
  let released = false;
  const queues = new WeakMap<Page, Promise<void>>();

  function sync(page: Page): Promise<void> {
    if (isHeadless()) return Promise.resolve();
    const work = (queues.get(page) ?? Promise.resolve()).then(async () => {
      if (disposed || page.isClosed() || isHeadless()) return;
      const current = session.getState();
      const expression = bannerSyncExpr({
        /* The pill stays for the whole turn: it shows "waiting" while the model thinks
         * instead of vanishing after each call and popping back (that read as flicker). */
        active: current.isOpen && !released,
        busy: current.refcount > 0,
        owner: current.owner,
        detail: current.detail,
        revision: ++revision,
        ...(lastCursor ? { cursor: lastCursor } : {}),
      });
      // Fast sync: only inject full script if banner is absent, otherwise run lightweight expression
      await Promise.all(page.frames().map(frame =>
        frame.evaluate(`(function(){ if (!window.__neoxAgentBanner) { ${AGENT_TAKEOVER_BANNER_SCRIPT} } ${expression} })()`).catch(() => {}),
      ));
    });
    queues.set(page, work);
    return work;
  }

  async function syncAll(): Promise<void> {
    if (isHeadless()) return;
    await Promise.all(context.pages().map(sync));
  }

  if (!isHeadless()) {
    await context.exposeBinding('__neoxBrowserControl', async ({ page, frame }, owner: unknown) => {
      if (disposed || frame !== page.mainFrame() || (owner !== 'agent' && owner !== 'user')) return;
      session.setControlOwner(owner);
      await syncAll();
    });
    await context.addInitScript({ content: AGENT_TAKEOVER_BANNER_SCRIPT });
  }

  function attach(page: Page): void {
    page.on('framenavigated', () => { void sync(page); });
    void sync(page);
  }
  context.on('page', attach);
  context.pages().forEach(attach);
  const off = session.on(event => {
    if (event.type === 'control:released') released = true;
    else if (event.type === 'tool:start' || event.type === 'session:open') released = false;
    const current = session.getState();
    const hd = isHeadless();
    if (event.type === 'session:open') {
      publishBrowserVisual({
        kind: 'status', ts: Date.now(), active: true, phase: 'thinking',
        label: '正在准备操作页面…', controlOwner: current.owner, running: true, headless: hd,
        sessionId: current.agentSessionId,
      });
    } else if (event.type === 'tool:start') {
      /* Guard against tsup-minified internal wrapper names (e.g. "pfe"/"kme") when detail is absent */
      const rawTool = String(event.tool || '');
      const knownTool = rawTool.startsWith('browser_') ? rawTool.replace(/^browser_/, '') : '';
      const rawDetail = String(event.detail || '').trim();
      const safeLabel = rawDetail && rawDetail !== rawTool
        ? rawDetail
        : knownTool === 'run'
          ? '执行浏览器步骤…'
          : knownTool === 'navigate'
            ? '打开网页…'
            : knownTool === 'screenshot'
              ? '查看页面画面…'
              : knownTool
                ? `${knownTool}`
                : '';
      if (safeLabel) {
        publishBrowserVisual({
          kind: 'status', ts: Date.now(), active: true, phase: 'move',
          action: knownTool || 'act',
          label: safeLabel,
          controlOwner: current.owner, running: true, headless: hd,
          sessionId: current.agentSessionId,
        });
      }
    } else if (event.type === 'tools:idle' && current.isOpen && !released) {
      publishBrowserVisual({
        kind: 'thinking', ts: Date.now(), active: true, phase: 'thinking',
        label: '思考下一步…', controlOwner: current.owner, running: true, headless: hd,
        sessionId: current.agentSessionId,
      });
    } else if (event.type === 'control:changed') {
      publishBrowserVisual({
        kind: 'status', ts: Date.now(), active: current.isOpen && !released,
        controlOwner: event.owner, running: true, headless: hd,
        sessionId: current.agentSessionId,
      });
    } else if (event.type === 'control:released' || event.type === 'session:close') {
      publishBrowserVisual({
        kind: 'status', ts: Date.now(), active: false, phase: 'idle',
        controlOwner: 'agent', running: getBrowserManager().hasOwnedContext(), headless: hd,
      });
    }
    void syncAll();
  });
  context.once('close', () => {
    disposed = true;
    off();
    context.off('page', attach);
    session.reset();
    publishBrowserVisual({ kind: 'status', ts: Date.now(), active: false, phase: 'idle', running: false, headless: true });
  });
  await syncAll();
}

/** Coordinates come from agent tools, never the user's physical mouse events. */
export async function moveAgentCursor(
  page: Page,
  x: number,
  y: number,
  pressed = false,
  meta?: CursorVisualMeta,
): Promise<void> {
  getBrowserSession().assertCurrentActivity();
  if (!Number.isFinite(x) || !Number.isFinite(y)) return;
  const rx = Math.round(x);
  const ry = Math.round(y);
  lastCursor = { x: rx, y: ry };
  const vp = getActiveViewportSize(page);
  const current = getBrowserSession().getState();
  const headless = getBrowserManager().isOwnedHeadless();
  /* Always publish live visual telemetry BEFORE headless early-return so right-side
   * AgentBrowserView & inline BrowserVisualCard render the smooth AI cursor + thinking badge. */
  publishBrowserVisual({
    kind: 'cursor',
    ts: Date.now(),
    phase: meta?.phase ?? (pressed ? 'act' : 'move'),
    action: meta?.action ?? (pressed ? 'click' : 'move'),
    label: meta?.label,
    thinking: meta?.thinking,
    x: rx,
    y: ry,
    viewportW: vp.width,
    viewportH: vp.height,
    rect: meta?.rect,
    active: true,
    controlOwner: current.owner,
    running: true,
    headless,
    sessionId: current.agentSessionId,
  });
  /* BU-001: Headless 模式下零等待跳过 DOM 内脚本滑行 (单步立省 280ms+) */
  if (headless) return;
  const labelArg = JSON.stringify(meta?.label ?? '');
  const rectArg = meta?.rect ? JSON.stringify(meta.rect) : 'null';
  const move = (down: boolean) => page.evaluate(
    `window.__neoxAgentBanner ? window.__neoxAgentBanner.moveCursor(${rx},${ry},${down},${labelArg},${rectArg}) : 0`,
  ).then((ms) => (typeof ms === 'number' ? ms : 0), () => 0);
  if (!pressed) { await move(false); return; }
  /* 可见窗口保留丝滑但极速的光标指示 (上限从 300ms 压至 75ms) */
  const glide = await move(false);
  if (glide > 0) await new Promise((r) => setTimeout(r, Math.min(glide, 75)));
  await move(true);
}

/** 非坐标动作（滚动 / 按键 / 导航 / 思考态）实时更新光标上的胶囊提示 */
export function publishBrowserActionLabel(
  page: Page | null,
  action: string,
  label: string,
  opts?: { phase?: 'thinking' | 'move' | 'act' | 'done'; thinking?: string; rect?: BrowserVisualRect },
): void {
  const vp = getActiveViewportSize(page);
  const current = getBrowserSession().getState();
  const headless = getBrowserManager().isOwnedHeadless();
  publishBrowserVisual({
    kind: opts?.phase === 'thinking' ? 'thinking' : 'cursor',
    ts: Date.now(),
    phase: opts?.phase ?? 'act',
    action,
    label,
    thinking: opts?.thinking,
    ...(lastCursor ? { x: lastCursor.x, y: lastCursor.y } : {}),
    viewportW: vp.width,
    viewportH: vp.height,
    rect: opts?.rect,
    active: true,
    controlOwner: current.owner,
    running: getBrowserManager().hasOwnedContext(),
    headless,
    sessionId: current.agentSessionId,
  });
  if (page && !page.isClosed() && !headless) {
    void page.evaluate(
      `window.__neoxAgentBanner && window.__neoxAgentBanner.setThinking && window.__neoxAgentBanner.setThinking(${JSON.stringify(label)})`,
    ).catch(() => {});
  }
}
