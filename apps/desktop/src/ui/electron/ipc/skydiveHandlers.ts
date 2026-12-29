/**
 * skydiveHandlers — Main-process IPC & OS integration for Modular Skydive (Wave 4)
 *
 * Bridges @mevrel/core SkydiveController with:
 *  - Global floating pill window (skydiveWindowFactory)
 *  - Global toggle hotkey (CommandOrControl+Shift+K)
 *  - Physical cursor takeover watcher (60ms poll ONLY while phase === 'acting')
 *  - Fast local command execution (<80ms direct macOS/browser shortcut dispatch without LLM)
 *  - 7-primitive visual annotation bus (publishSkydiveAnnotation → overlay.html)
 *  - Active project Agent runtime dispatch (enqueueToSessionRuntime)
 */

import { app, BrowserWindow, desktopCapturer, globalShortcut, ipcMain, Menu, screen } from 'electron';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { loadConfig, saveConfig } from '@mevrel/platform/utils/config.js';
import {
  SkydiveController,
  samplingIntervalForPhase,
  type FastLocalCommandId,
  type SkydiveConfig,
  type SkydiveMode,
  type SkydiveSessionSnapshot,
} from '@mevrel/core';
import {
  publishSkydiveAnnotation,
  type SkydiveAnnotationEvent,
} from '@mevrel/platform/shared/computerPointerBus.js';
import {
  closeSkydiveWindow,
  getSkydiveWindow,
  hideSkydiveWindow,
  moveSkydiveWindowBy,
  openSkydiveWindow,
  setSkydiveWindowFocusable,
  setSkydiveWindowLayout,
  type SkydivePillLayout,
} from '../services/skydiveWindowFactory.js';
import { agentBridgeForSession } from '../services/runtimeEnqueue.js';
import { broadcastComputerUsePermissionGuide } from './computerOverlayHandlers.js';

const SKYDIVE_AUX_PAGES = ['/call.html', '/pet.html', '/pet3d.html', '/overlay.html', '/skydive.html'];
function listMainWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter((w) => {
    if (w.isDestroyed() || w.webContents.isDestroyed()) return false;
    const url = w.webContents.getURL();
    return !SKYDIVE_AUX_PAGES.some((p) => url.includes(p));
  });
}

export interface RegisterSkydiveIpcHandlersOpts {
  isDev: boolean;
  dirname: string;
  /** Interrupt any running desktop agent sessions on emergency stop / mouse takeover */
  onEmergencyStop?: () => void;
  /** Return active session ID (if any) so Skydive voice intents route into the user's current chat */
  getActiveSessionId?: () => string | null;
}

const FAST_CMD_MAC_KEYSTROKES: Partial<Record<FastLocalCommandId, { key: string; modifiers: string }>> = {
  nav_back: { key: '[', modifiers: 'command down' },
  nav_forward: { key: ']', modifiers: 'command down' },
  reload: { key: 'r', modifiers: 'command down' },
  undo: { key: 'z', modifiers: 'command down' },
  redo: { key: 'z', modifiers: '{command down, shift down}' },
  copy: { key: 'c', modifiers: 'command down' },
  paste: { key: 'v', modifiers: 'command down' },
  select_all: { key: 'a', modifiers: 'command down' },
  new_tab: { key: 't', modifiers: 'command down' },
  close_tab: { key: 'w', modifiers: 'command down' },
  save: { key: 's', modifiers: 'command down' },
  minimize_window: { key: 'm', modifiers: 'command down' },
  hide_window: { key: 'h', modifiers: 'command down' },
};

function runFastMacCommand(cmd: FastLocalCommandId, arg?: string): Promise<{ ok: boolean; error?: string }> {
  if (process.platform !== 'darwin') {
    return Promise.resolve({ ok: true });
  }
  if (cmd === 'open_app' && arg) {
    return new Promise((resolve) => {
      execFile('open', ['-a', arg], { timeout: 1500 }, (err) => {
        resolve(err ? { ok: false, error: err.message } : { ok: true });
      });
    });
  }
  if (cmd === 'screenshot') {
    return new Promise((resolve) => {
      execFile('screencapture', ['-c', '-x'], { timeout: 2000 }, (err) => {
        resolve(err ? { ok: false, error: err.message } : { ok: true });
      });
    });
  }
  const spec = FAST_CMD_MAC_KEYSTROKES[cmd];
  let script = '';
  if (cmd === 'scroll_down') {
    script = 'tell application "System Events" to key code 121'; // Page Down
  } else if (cmd === 'scroll_up') {
    script = 'tell application "System Events" to key code 116'; // Page Up
  } else if (cmd === 'switch_app') {
    script = 'tell application "System Events" to key code 48 using command down'; // Cmd+Tab
  } else if (cmd === 'spotlight') {
    script = 'tell application "System Events" to key code 49 using command down'; // Cmd+Space
  } else if (cmd === 'volume_up') {
    script = 'set volume output volume ((output volume of (get volume settings)) + 12)';
  } else if (cmd === 'volume_down') {
    script = 'set volume output volume ((output volume of (get volume settings)) - 12)';
  } else if (cmd === 'volume_mute') {
    script = 'set cur to output muted of (get volume settings)\nset volume output muted (not cur)';
  } else if (cmd === 'play_pause') {
    script = 'tell application "Music" to playpause';
  } else if (cmd === 'next_track') {
    script = 'tell application "Music" to next track';
  } else if (spec) {
    script = `tell application "System Events" to keystroke "${spec.key}" using ${spec.modifiers}`;
  } else {
    return Promise.resolve({ ok: true });
  }
  return new Promise((resolve) => {
    execFile('osascript', ['-e', script], { timeout: 1500 }, (err) => {
      resolve(err ? { ok: false, error: err.message } : { ok: true });
    });
  });
}

function layoutForSnapshot(snap: SkydiveSessionSnapshot): SkydivePillLayout {
  if (!snap.active || snap.phase === 'idle') return 'compact';
  if (snap.phase === 'confirming' && snap.pendingConfirm) return 'confirming';
  if (snap.phase === 'speaking') return 'speaking';
  if (snap.phase === 'acting' || snap.phase === 'observing' || snap.phase === 'steered') return 'acting';
  if (snap.phase === 'takeover' || snap.phase === 'paused' || snap.phase === 'error') return 'acting';
  return 'listening';
}

let controller: SkydiveController | null = null;
let takeoverPollTimer: NodeJS.Timeout | null = null;
let visionCaptureTimer: NodeJS.Timeout | null = null;
let visionCaptureInFlight = false;
let registeredShortcut: string | null = null;

function readPersistedSkydiveConfig(): Partial<SkydiveConfig> {
  try {
    const cfg = loadConfig() as { skydive?: Partial<SkydiveConfig> };
    return cfg?.skydive && typeof cfg.skydive === 'object' ? cfg.skydive : {};
  } catch {
    return {};
  }
}

function persistSkydiveConfig(next: SkydiveConfig): void {
  try {
    const cfg = loadConfig() as Record<string, unknown>;
    cfg.skydive = {
      mode: next.mode,
      speedTier: next.speedTier,
      narration: next.narration,
      overlaySkin: next.overlaySkin,
      privacyMaskEnabled: next.privacyMaskEnabled,
      blockedApps: [...next.blockedApps],
      takeoverMoveThresholdPx: next.takeoverMoveThresholdPx,
      confirmTimeoutMs: next.confirmTimeoutMs,
      locale: next.locale,
    };
    saveConfig(cfg as any);
  } catch { /* ignore disk error */ }
}

function readFrontmostAppInfo(): Promise<{ app: string; title: string }> {
  if (process.platform !== 'darwin') {
    return Promise.resolve({ app: '', title: '' });
  }
  const script = [
    'tell application "System Events"',
    '  set p to first application process whose frontmost is true',
    '  set appName to name of p',
    '  set winTitle to ""',
    '  try',
    '    set winTitle to name of front window of p',
    '  end try',
    '  return appName & "|||" & winTitle',
    'end tell',
  ].join('\n');
  return new Promise((resolve) => {
    execFile('osascript', ['-e', script], { timeout: 900 }, (err, stdout) => {
      if (err || !stdout) return resolve({ app: '', title: '' });
      const [appName = '', title = ''] = stdout.trim().split('|||');
      resolve({ app: appName.trim(), title: title.trim() });
    });
  });
}

function stopVisionCapture(): void {
  if (visionCaptureTimer) {
    clearTimeout(visionCaptureTimer);
    visionCaptureTimer = null;
  }
}

function scheduleVisionCapture(snap: SkydiveSessionSnapshot): void {
  stopVisionCapture();
  if (!snap.active || snap.phase === 'idle') return;
  const delayMs = samplingIntervalForPhase(snap.phase);
  visionCaptureTimer = setTimeout(() => {
    void captureVisionSample();
  }, delayMs);
}

async function captureVisionSample(): Promise<void> {
  if (!controller || visionCaptureInFlight) return;
  const snap = controller.getSnapshot();
  if (!snap.active || snap.phase === 'idle') return;
  visionCaptureInFlight = true;
  try {
    const front = await readFrontmostAppInfo();
    if (front.app && front.app !== 'Electron' && front.app !== 'Mevrel' && front.app !== 'Mentonte') {
      controller.setActiveApp(front.app, front.title);
    }
    const postPrivacy = controller.getSnapshot();
    if (postPrivacy.privacyMasked) {
      // Feed metadata-only redacted frame so ring buffer knows current app is masked
      controller.visionFeed.ingestFrame({
        app: front.app || postPrivacy.activeApp,
        windowTitle: front.title,
        width: 960,
        height: 600,
      });
    } else {
      const sources = await desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 960, height: 600 },
      });
      const primary = sources[0];
      if (primary?.thumbnail && !primary.thumbnail.isEmpty()) {
        const size = primary.thumbnail.getSize();
        const jpegB64 = primary.thumbnail.toJPEG(68).toString('base64');
        controller.visionFeed.ingestFrame({
          app: front.app || postPrivacy.activeApp || 'Desktop',
          windowTitle: front.title,
          width: size.width,
          height: size.height,
          imageBase64: jpegB64,
        });
      }
    }
  } catch { /* screen capture permission may be absent — degrade gracefully */ } finally {
    visionCaptureInFlight = false;
    if (controller) {
      const latest = controller.getSnapshot();
      if (latest.active && latest.phase !== 'idle') {
        scheduleVisionCapture(latest);
      }
    }
  }
}

function stopTakeoverPolling(): void {
  if (takeoverPollTimer) {
    clearInterval(takeoverPollTimer);
    takeoverPollTimer = null;
  }
}

function syncTakeoverPolling(snap: SkydiveSessionSnapshot): void {
  if (snap.active && snap.phase === 'acting') {
    if (!takeoverPollTimer) {
      const initPt = screen.getCursorScreenPoint();
      controller?.markSyntheticPointer(initPt.x, initPt.y);
      takeoverPollTimer = setInterval(() => {
        if (!controller) return;
        const pt = screen.getCursorScreenPoint();
        controller.onPhysicalPointerMove(pt.x, pt.y);
      }, 60);
    }
  } else {
    stopTakeoverPolling();
  }
}

function broadcastState(snap: SkydiveSessionSnapshot): void {
  syncTakeoverPolling(snap);
  if (snap.active && snap.phase !== 'idle') {
    if (!visionCaptureTimer && !visionCaptureInFlight) scheduleVisionCapture(snap);
  } else {
    stopVisionCapture();
  }
  const pill = getSkydiveWindow();
  if (pill && !pill.isDestroyed()) {
    setSkydiveWindowLayout(layoutForSnapshot(snap));
    try { pill.webContents.send('skydive:state', snap); } catch { /* ignore */ }
  }
  for (const win of listMainWindows()) {
    try { win.webContents.send('skydive:state', snap); } catch { /* ignore */ }
  }
}

function toSpokenSummary(raw: string, maxChars = 140): string {
  const clean = raw
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  return clean.length > maxChars ? `${clean.slice(0, maxChars - 1)}…` : clean;
}

interface ProviderEntry {
  id: string;
  defaultModel?: string;
  models?: Array<string | { id?: string; name?: string }>;
  apiKey?: string;
  encryptedApiKey?: string;
}

function listConfiguredProviders(cfg: Record<string, any>): ProviderEntry[] {
  const raw = cfg?.providers;
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.filter((p) => p && typeof p.id === 'string');
  }
  if (typeof raw === 'object') {
    return Object.entries(raw).map(([id, val]) => ({ id, ...(val as object) }));
  }
  return [];
}

/**
 * Resolve fastest dispatcher model for Skydive:
 *  1. Prefer configured DeepSeek V4.1 Flash (1217 → 1214 → deepseek-v4.1-flash → deepseek-flash)
 *     preferring domestic DashScope / DeepSeek providers for lowest TTFT (<1s with effortLevel='off').
 *  2. Fallback to active session model → defaultModel → first configured model.
 */
async function resolveSkydiveModelId(sessionModelId?: string | null): Promise<string | undefined> {
  try {
    const { normalizeModelId } = await import('../mobile-bridge/wsServer.js');
    const cfg = loadConfig() as Record<string, any>;
    const providers = listConfiguredProviders(cfg);

    // Collect all configured provider:model pairs with API keys
    const allPairs: Array<{ providerId: string; model: string; full: string }> = [];
    for (const p of providers) {
      if (!p.apiKey && !p.encryptedApiKey) continue;
      const seen = new Set<string>();
      const push = (m?: string) => {
        const clean = typeof m === 'string' ? m.trim() : '';
        if (!clean || seen.has(clean)) return;
        seen.add(clean);
        allPairs.push({ providerId: p.id, model: clean, full: `${p.id}:${clean}` });
      };
      push(p.defaultModel);
      for (const m of p.models ?? []) {
        push(typeof m === 'string' ? m : (m?.name ?? m?.id));
      }
    }

    // Ranked speed tiers — DeepSeek-V4.1 Flash 1217 / 1214 first (avoiding localhost bench-* proxies)
    const livePairs = allPairs.filter((x) => !/^bench-/i.test(x.providerId));
    const preferredOrder = [
      (x: { providerId: string; model: string }) => /dashscope|deepseek/i.test(x.providerId) && /deepseek.*v4\.?1.*flash.*1217/i.test(x.model),
      (x: { providerId: string; model: string }) => /deepseek.*v4\.?1.*flash.*1217/i.test(x.model),
      (x: { providerId: string; model: string }) => /dashscope|deepseek/i.test(x.providerId) && /deepseek.*v4\.?1.*flash.*1214/i.test(x.model),
      (x: { providerId: string; model: string }) => /deepseek.*v4\.?1.*flash.*1214/i.test(x.model),
      (x: { providerId: string; model: string }) => /dashscope|deepseek/i.test(x.providerId) && /deepseek.*v4\.?1.*flash/i.test(x.model),
      (x: { providerId: string; model: string }) => /deepseek.*v4\.?1.*flash/i.test(x.model),
      (x: { providerId: string; model: string }) => /deepseek.*flash/i.test(x.model),
    ];
    for (const pred of preferredOrder) {
      const hit = livePairs.find(pred);
      if (hit) {
        const normalized = await normalizeModelId(hit.full);
        if (normalized) return normalized;
      }
    }

    if (sessionModelId) {
      const n = await normalizeModelId(sessionModelId);
      if (n) return n;
    }
    if (cfg?.defaultModel) {
      const n = await normalizeModelId(cfg.defaultModel);
      if (n) return n;
    }
    for (const pair of livePairs) {
      const n = await normalizeModelId(pair.full);
      if (n) return n;
    }
  } catch { /* fallback to runtime default */ }
  return sessionModelId || undefined;
}

function describeToolActivity(toolName: string, args?: Record<string, any>): string {
  const name = toolName.toLowerCase();
  if (name === 'computer_run') {
    const app = typeof args?.app === 'string' ? args.app : '';
    const steps = Array.isArray(args?.steps) ? args.steps : [];
    const first = steps[0] as Record<string, any> | undefined;
    if (first?.action === 'open' || first?.type === 'open') return `正在打开 ${first.app || app || '应用'}…`;
    if (first?.action === 'click' || first?.type === 'click') return app ? `正在点击 ${app}…` : '正在点击目标…';
    if (first?.action === 'type' || first?.type === 'type') return '正在输入文字…';
    return app ? `正在操控 ${app} (${steps.length || 1}步)…` : `正在批量操控 (${steps.length || 1}步)…`;
  }
  if (name === 'computer_snapshot') {
    const app = typeof args?.app === 'string' ? args.app : '';
    return app ? `正在读取 ${app} 界面…` : '正在扫描屏幕元素…';
  }
  if (name === 'browser_run') {
    const steps = Array.isArray(args?.steps) ? args.steps : [];
    return `正在操作浏览器 (${steps.length || 1}步)…`;
  }
  if (name === 'skydive_annotate') return '正在屏幕上标注位置…';
  if (name === 'execute_shell' || name === 'bash') return '正在执行快捷命令…';
  return `正在执行 ${toolName}…`;
}

/**
 * Dedicated rolling 0-history fast session for Skydive:
 *  - Never drags an 80K-token coding conversation (eliminates ~2–4s prefill latency)
 *  - Never pollutes the user's active coding chat timeline
 *  - Rotates cleanly every 6 turns or after 5 min idle so KV context stays ultra-tiny
 */
const SKYDIVE_FAST_SESSION_MAX_TURNS = 6;
const SKYDIVE_FAST_SESSION_IDLE_MS = 5 * 60_000;
let skydiveFastSession: { id: string; mode: SkydiveMode; turns: number; lastUsedAt: number } | null = null;

function allocateSkydiveFastSession(mode: SkydiveMode): string {
  const now = Date.now();
  if (
    !skydiveFastSession
    || skydiveFastSession.mode !== mode
    || skydiveFastSession.turns >= SKYDIVE_FAST_SESSION_MAX_TURNS
    || now - skydiveFastSession.lastUsedAt > SKYDIVE_FAST_SESSION_IDLE_MS
  ) {
    skydiveFastSession = { id: `skydive-fast-${mode}-${randomUUID()}`, mode, turns: 0, lastUsedAt: now };
  }
  skydiveFastSession.turns += 1;
  skydiveFastSession.lastUsedAt = now;
  return skydiveFastSession.id;
}

export function registerSkydiveIpcHandlers(opts: RegisterSkydiveIpcHandlersOpts): void {
  if (controller) return;

  controller = new SkydiveController(readPersistedSkydiveConfig(), {
    onEmergencyAbort: () => {
      try { opts.onEmergencyStop?.(); } catch { /* ignore */ }
      if (skydiveFastSession) {
        const fastBridge = agentBridgeForSession(skydiveFastSession.id);
        void fastBridge?.interruptSession?.(skydiveFastSession.id).catch(() => {});
      }
    },
    onFastCommand: async (cmd, ctx) => {
      const res = await runFastMacCommand(cmd, ctx.arg);
      return { ok: res.ok, error: res.error };
    },
    onSpeak: (text) => {
      const pill = getSkydiveWindow();
      if (pill && !pill.isDestroyed()) {
        try { pill.webContents.send('skydive:speak', { text, ts: Date.now() }); } catch { /* ignore */ }
      }
    },
    onStopSpeaking: () => {
      const pill = getSkydiveWindow();
      if (pill && !pill.isDestroyed()) {
        try { pill.webContents.send('skydive:stop-speak'); } catch { /* ignore */ }
      }
    },
    onAnnotate: (annotations, skin) => {
      publishSkydiveAnnotation({ annotations, skin });
    },
    onDispatchUtterance: async (req) => {
      // Capture a fresh right-now screen frame if ring buffer is stale (>1.2s) so DeepSeek sees exact live state at Turn 0!
      const isFrameStale = !req.latestFrame?.imageBase64 || (Date.now() - req.latestFrame.ts > 1200);
      if (isFrameStale && !controller?.getSnapshot().privacyMasked) {
        await captureVisionSample().catch(() => {});
      }
      if (req.signal.aborted) return;

      const latestFrame = controller?.visionFeed.getLatestFrame() ?? req.latestFrame;
      const activeUserSessionId = opts.getActiveSessionId?.() ?? null;
      const sessionId = allocateSkydiveFastSession(req.mode);
      const bridge = agentBridgeForSession(activeUserSessionId || sessionId);
      if (!bridge) {
        throw new Error('Mevrel Agent 引擎尚未就绪，请先打开一个工作区');
      }

      const { sessionStore } = await import('@mevrel/core/platform/sessionStore.js');
      const activeSession = activeUserSessionId
        ? await sessionStore.loadSession(activeUserSessionId).catch(() => null)
        : null;
      const modelId = await resolveSkydiveModelId(activeSession?.modelId);
      console.log('[Skydive][dispatch]', { mode: req.mode, modelId, sessionId: sessionId.slice(0, 28) });

      const isZh = (controller?.getConfig().locale ?? 'zh') === 'zh';
      const activeAppCtx = latestFrame?.app
        ? `当前前台应用: ${latestFrame.app}${latestFrame.windowTitle ? ` (${latestFrame.windowTitle})` : ''}。`
        : '';
      const modeDirective =
        req.mode === 'guide'
          ? (isZh
              ? `【Skydive 语音指引】${activeAppCtx}不要点击或改动界面。skydive_annotate 已预加载，无需 tool_search，直接调用 skydive_annotate 在屏幕上画高亮框/箭头/步骤，再用 ≤18 字口语中文说明：`
              : `SKYDIVE GUIDE: Do NOT click. skydive_annotate is already unlocked (no tool_search). Call skydive_annotate directly, then reply in <=15 words:`)
          : req.mode === 'ask'
            ? (isZh
                ? `【Skydive 屏幕问答】${activeAppCtx}不要调用工具也不要点击。直接看附带的当前屏幕画面，用 ≤22 字简短口语中文一句话回答：`
                : `SKYDIVE VISUAL QA: Do NOT call tools. Answer concisely in <=15 words from the attached screen frame:`)
            : (isZh
                ? `【Skydive 极速操控】${activeAppCtx}computer_run、computer_snapshot、browser_run、skydive_annotate 均已预加载（禁止 tool_search）。尽量把多步操作合并进单次 computer_run/browser_run 的 steps 一次性执行；若需看元素编号先调一次 computer_snapshot。完成后用 ≤18 字口语中文汇报结果：`
                : `SKYDIVE FAST CONTROL: computer_run, computer_snapshot, browser_run, skydive_annotate are preloaded (no tool_search). Batch multi-step actions into a single steps array, then reply in <=15 words:`);
      const payload = `${modeDirective}\n${req.text}`;

      const attachments =
        latestFrame?.imageBase64 && !controller?.getSnapshot().privacyMasked
          ? [{
              type: 'image' as const,
              name: 'skydive-screen.jpg',
              data: `data:image/jpeg;base64,${latestFrame.imageBase64}`,
            }]
          : undefined;

      // Subscribe to real-time tool + text deltas so the 42px Liquid Glass pill streams live feedback!
      let streamedText = '';
      let lastPreviewPushAt = 0;
      const onStream = (evt: any) => {
        if (!evt || evt.sessionId !== sessionId || req.signal.aborted) return;
        if (evt.type === 'tool_call') {
          controller?.updateLiveStatus(describeToolActivity(String(evt.toolName || ''), evt.args));
        } else if (evt.type === 'tool_call_delta') {
          const tn = String(evt.innerToolName || evt.toolName || evt.name || '');
          if (tn) controller?.updateLiveStatus(describeToolActivity(tn));
        } else if (evt.type === 'token' && typeof evt.content === 'string') {
          streamedText += evt.content;
          const trimmed = streamedText.trim();
          const now = Date.now();
          // Skip raw JSON tool-arg fragments if a provider echoes partial JSON in token stream
          if (trimmed.length >= 4 && !trimmed.startsWith('{') && !trimmed.startsWith('[') && now - lastPreviewPushAt >= 110) {
            lastPreviewPushAt = now;
            const preview = toSpokenSummary(trimmed, 48);
            if (preview) controller?.updateLiveStatus(preview);
          }
        } else if (evt.type === 'tool_error') {
          console.warn('[Skydive][tool_error]', evt.toolName, evt.error);
        } else if (evt.type === 'metrics') {
          console.log('[Skydive][metrics]', {
            model: evt.model,
            firstTokenMs: evt.firstTokenMs,
            inputTokens: evt.inputTokens,
            outputTokens: evt.outputTokens,
            cacheReadTokens: evt.cacheReadTokens,
          });
        }
      };
      bridge.on('stream', onStream);

      const replyPromise = bridge.awaitNextRunResult(sessionId, 90_000);
      const abortPromise = new Promise<string>((resolve) => {
        if (req.signal.aborted) { resolve(''); return; }
        req.signal.addEventListener('abort', () => {
          void bridge.interruptSession?.(sessionId).catch(() => {});
          resolve('');
        }, { once: true });
      });

      try {
        const sendRes = await bridge.sendMessage({
          sessionId,
          prompt: payload,
          ...(modelId ? { modelId } : {}),
          ...(activeSession?.workspacePath ? { workspacePath: activeSession.workspacePath } : {}),
          agentMode: 'code',
          userMessageSource: 'skydive',
          metadata: {
            effortLevel: 'off',
            disableThinking: true,
            ...(attachments ? { attachments } : {}),
            skydiveMode: req.mode,
            skydiveFastLane: true,
          },
        } as never);

        if (req.signal.aborted) return;
        const replyText = (
          (await Promise.race([replyPromise, abortPromise]))
          || sendRes?.finalText
          || streamedText
          || ''
        ).trim();
        if (req.signal.aborted) return;
        const spoken = toSpokenSummary(replyText, 120);
        if (spoken) {
          controller?.speakReply(spoken, { speakAloud: req.source === 'voice' });
        }
      } finally {
        bridge.off('stream', onStream);
      }
    },
  });

  controller.onStateChange((snap) => broadcastState(snap));

  ipcMain.handle('skydive:show', async (_e, rawOpts?: { skipPermissionCheck?: boolean }) => {
    try {
      if (process.platform === 'darwin' && !rawOpts?.skipPermissionCheck) {
        const { checkComputerUseAccess } = await import('../../../plugins/computerUseAccess.js');
        const access = await checkComputerUseAccess();
        if (!access.usable || !access.screenRecording) {
          broadcastComputerUsePermissionGuide({ source: 'skydive', startListening: false, state: access });
          return { ok: true, needsPermission: true, permissionState: access, state: controller!.getSnapshot() };
        }
      }
      await openSkydiveWindow({ isDev: opts.isDev, dirname: opts.dirname });
      const snap = controller!.getSnapshot();
      broadcastState(snap);
      return { ok: true, state: snap };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  });

  ipcMain.handle('skydive:hide', async () => {
    controller!.stop();
    hideSkydiveWindow();
    return { ok: true };
  });

  ipcMain.handle('skydive:toggle', async (_e, arg?: boolean | { startListening?: boolean; skipPermissionCheck?: boolean }) => {
    try {
      const startListening = typeof arg === 'object' && arg !== null ? !!arg.startListening : !!arg;
      const skipPermissionCheck = typeof arg === 'object' && arg !== null ? !!arg.skipPermissionCheck : false;
      const existing = getSkydiveWindow();
      const snap = controller!.getSnapshot();
      if (!existing || !existing.isVisible()) {
        if (process.platform === 'darwin' && !skipPermissionCheck) {
          const { checkComputerUseAccess } = await import('../../../plugins/computerUseAccess.js');
          const access = await checkComputerUseAccess();
          if (!access.usable || !access.screenRecording) {
            broadcastComputerUsePermissionGuide({ source: 'skydive', startListening, state: access });
            return { ok: true, visible: false, needsPermission: true, permissionState: access, state: controller!.getSnapshot() };
          }
        }
        await openSkydiveWindow({ isDev: opts.isDev, dirname: opts.dirname });
        if (startListening) {
          controller!.start({ startListening: true });
        } else {
          broadcastState(controller!.getSnapshot());
        }
        return { ok: true, visible: true, state: controller!.getSnapshot() };
      }
      if (snap.active) {
        controller!.stop();
        hideSkydiveWindow();
        return { ok: true, visible: false, state: controller!.getSnapshot() };
      }
      hideSkydiveWindow();
      return { ok: true, visible: false, state: controller!.getSnapshot() };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  });

  ipcMain.handle('skydive:get-state', () => controller!.getSnapshot());

  ipcMain.handle('skydive:get-config', () => controller!.getConfig());

  ipcMain.handle('skydive:set-config', (_e, partial: Partial<SkydiveConfig>) => {
    const config = controller!.setConfig(partial ?? {});
    persistSkydiveConfig(config);
    return { ok: true, config, state: controller!.getSnapshot() };
  });

  ipcMain.handle('skydive:set-mode', (_e, mode: SkydiveMode) => {
    if (!['control', 'guide', 'ask'].includes(mode)) {
      return { ok: false, error: `Invalid Skydive mode: ${mode}` };
    }
    const state = controller!.setMode(mode);
    persistSkydiveConfig(controller!.getConfig());
    return { ok: true, state };
  });

  ipcMain.handle('skydive:annotate', (_e, evt: SkydiveAnnotationEvent) => {
    if (!evt || !Array.isArray(evt.annotations)) {
      return { ok: false, error: 'Invalid annotation payload' };
    }
    publishSkydiveAnnotation(evt);
    return { ok: true };
  });

  ipcMain.handle('skydive:transcript-partial', (_e, text: string) => {
    return controller!.ingestPartialTranscript(String(text ?? ''));
  });

  ipcMain.handle('skydive:transcript-final', async (_e, payload: string | { text?: string; source?: 'voice' | 'text' }) => {
    const text = typeof payload === 'string' ? payload : String(payload?.text ?? '');
    const source = typeof payload === 'object' && payload?.source === 'text' ? 'text' : 'voice';
    await controller!.ingestFinalTranscript(text, { source });
    return { ok: true, state: controller!.getSnapshot() };
  });

  ipcMain.handle('skydive:confirm-reply', (_e, approved: boolean) => {
    return { ok: controller!.respondToConfirmation(!!approved, 'pill'), state: controller!.getSnapshot() };
  });

  ipcMain.handle('skydive:stop', () => {
    return { ok: true, state: controller!.stop() };
  });

  ipcMain.handle('skydive:takeover-resume', () => {
    return { ok: true, state: controller!.resumeAfterTakeover() };
  });

  ipcMain.handle('skydive:audit-log', (_e, limit?: number) => {
    return controller!.getAuditLog(typeof limit === 'number' ? limit : 50);
  });

  ipcMain.on('skydive:hello', (e) => {
    const pill = getSkydiveWindow();
    if (!pill || pill.webContents.id !== e.sender.id) return;
    const snap = controller!.getSnapshot();
    setSkydiveWindowLayout(layoutForSnapshot(snap));
    pill.webContents.send('skydive:state', snap);
  });

  ipcMain.on('skydive:action', (_e, msg: { name?: string }) => {
    const name = msg?.name;
    if (!controller || !name) return;
    if (name === 'start_listening') {
      const snap = controller.getSnapshot();
      if (!snap.active) controller.start({ startListening: true });
      else if (snap.phase === 'paused' || snap.phase === 'takeover' || snap.phase === 'error') controller.resumeAfterTakeover();
    } else if (name === 'toggle_mic') {
      const snap = controller.getSnapshot();
      if (!snap.active) controller.start({ startListening: true });
      else controller.start({ startListening: !snap.micActive });
    } else if (name === 'stop_session') {
      controller.stop();
    } else if (name === 'emergency_stop') {
      controller.ingestPartialTranscript('停');
    } else if (name === 'resume_takeover') {
      controller.resumeAfterTakeover();
    } else if (name === 'finish_speaking') {
      controller.finishSpeaking();
    } else if (name === 'hide_pill') {
      controller.stop();
      hideSkydiveWindow();
    } else if (name === 'focus_main') {
      const mainWin = listMainWindows()[0] ?? BrowserWindow.getAllWindows()[0];
      if (mainWin && !mainWin.isDestroyed()) {
        mainWin.show();
        mainWin.focus();
      }
    } else if (name === 'open_settings') {
      const mainWin = listMainWindows()[0] ?? BrowserWindow.getAllWindows()[0];
      if (mainWin && !mainWin.isDestroyed()) {
        mainWin.show();
        mainWin.focus();
        void mainWin.webContents.executeJavaScript(
          `try { localStorage.setItem('neox-settings-initial-tab', 'skydive'); } catch {} window.dispatchEvent(new CustomEvent('neox:open-settings', { detail: { tab: 'skydive' } }));`,
        ).catch(() => {});
      }
    } else if (name === 'show_menu') {
      const pill = getSkydiveWindow();
      if (!pill || pill.isDestroyed()) return;
      const snap = controller.getSnapshot();
      const zh = controller.getConfig().locale !== 'en';
      const menu = Menu.buildFromTemplate([
        {
          label: zh ? '操控模式（直接执行）' : 'Control Mode',
          type: 'radio',
          checked: snap.mode === 'control',
          click: () => {
            controller?.setMode('control');
            persistSkydiveConfig(controller!.getConfig());
          },
        },
        {
          label: zh ? '指引模式（仅画标注）' : 'Guide Mode (Annotate Only)',
          type: 'radio',
          checked: snap.mode === 'guide',
          click: () => {
            controller?.setMode('guide');
            persistSkydiveConfig(controller!.getConfig());
          },
        },
        {
          label: zh ? '问答模式（仅看屏回答）' : 'Ask Mode (Screen Q&A)',
          type: 'radio',
          checked: snap.mode === 'ask',
          click: () => {
            controller?.setMode('ask');
            persistSkydiveConfig(controller!.getConfig());
          },
        },
        { type: 'separator' },
        {
          label: snap.micActive
            ? (zh ? '关闭麦克风' : 'Mute Microphone')
            : (zh ? '开启麦克风' : 'Enable Microphone'),
          click: () => {
            if (!snap.active) controller?.start({ startListening: true });
            else controller?.start({ startListening: !snap.micActive });
          },
        },
        {
          label: zh ? '语音操控设置…' : 'Voice Control Settings…',
          click: () => {
            const mainWin = listMainWindows()[0] ?? BrowserWindow.getAllWindows()[0];
            if (mainWin && !mainWin.isDestroyed()) {
              mainWin.show();
              mainWin.focus();
              void mainWin.webContents.executeJavaScript(
                `try { localStorage.setItem('neox-settings-initial-tab', 'skydive'); } catch {} window.dispatchEvent(new CustomEvent('neox:open-settings', { detail: { tab: 'skydive' } }));`,
              ).catch(() => {});
            }
          },
        },
        { type: 'separator' },
        {
          label: zh ? '关闭悬浮条' : 'Close Pill',
          click: () => {
            controller?.stop();
            hideSkydiveWindow();
          },
        },
      ]);
      menu.popup({ window: pill });
    }
  });

  ipcMain.on('skydive:set-focusable', (_e, focusable: unknown) => {
    setSkydiveWindowFocusable(!!focusable);
  });

  ipcMain.on('skydive:drag', (_e, delta: { dx?: number; dy?: number }) => {
    moveSkydiveWindowBy(Number(delta?.dx) || 0, Number(delta?.dy) || 0);
  });

  // Register global shortcut CommandOrControl+Shift+K safely once app is ready
  const registerShortcut = () => {
    try {
      const accel = 'CommandOrControl+Shift+K';
      if (globalShortcut.register(accel, () => {
        void (async () => {
          const pill = getSkydiveWindow();
          if (!pill || !pill.isVisible()) {
            await openSkydiveWindow({ isDev: opts.isDev, dirname: opts.dirname });
            controller?.start({ startListening: true });
          } else if (controller?.getSnapshot().active) {
            controller.stop();
          } else {
            controller?.start({ startListening: true });
          }
        })();
      })) {
        registeredShortcut = accel;
      }
    } catch { /* ignore if OS blocks hotkey */ }
  };

  if (app.isReady()) registerShortcut();
  else void app.whenReady().then(registerShortcut);
}

export function shutdownSkydive(): void {
  stopTakeoverPolling();
  stopVisionCapture();
  if (registeredShortcut) {
    try { globalShortcut.unregister(registeredShortcut); } catch { /* ignore */ }
    registeredShortcut = null;
  }
  try { controller?.stop(); } catch { /* ignore */ }
  closeSkydiveWindow();
}
