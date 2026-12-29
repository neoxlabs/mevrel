
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NEOX_HOME_DIRNAME } from '@mevrel/kernel/platform/neoxHome.js';
import type { CrashReporter } from '@mevrel/platform/platform/crashReport/index.js';

const LOG_MAX_BYTES = 5 * 1024 * 1024;
const MAIN_LAG_SAMPLE_MS = 500;
const MAIN_LAG_WARN_MS = 1000;
const MAIN_LAG_IGNORE_MS = 120_000;
const RENDERER_FRAME_REPORT_MS = 3000; /* 长帧 ≥1s 都记日志, ≥3s 才上报 */
const STACK_TIMEOUT_MS = 2000;

export function hangLogPath(): string {
  return path.join(os.homedir(), NEOX_HOME_DIRNAME, 'logs', 'hang.log');
}

/** 追加一行; 超过 5MB 先把旧的挪成 hang.log.1。失败一律吞掉 —— 记录本身不能制造卡顿或崩溃。 */
export function appendHangLog(entry: Record<string, unknown>, file = hangLogPath()): void {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      if (fs.statSync(file).size > LOG_MAX_BYTES) fs.renameSync(file, `${file}.1`);
    } catch { /* 文件还不存在 */ }
    fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), pid: process.pid, ...entry })}\n`);
  } catch { /* ignore */ }
}

/** 渲染进程 LoAF 报上来的脚本归属 (preload 原样转发, 这里再收一遍口子) */
export interface LongFrameScript {
  invoker?: string;
  invokerType?: string;
  sourceURL?: string;
  sourceFunctionName?: string;
  sourceCharPosition?: number;
  duration?: number;
  forcedStyleAndLayoutDuration?: number;
}
export interface LongFramePayload {
  duration: number;
  blockingDuration?: number;
  styleAndLayoutDuration?: number;
  scripts?: LongFrameScript[];
  /** 当前页面路由 (hash), 不含查询参数 */
  route?: string;
}

/** 脚本 URL 只留文件名 (bundle 名带 hash, 足够对上 sourcemap), 不留本机路径 */
function scriptFile(url: string | undefined): string {
  if (!url) return '?';
  try { return path.posix.basename(new URL(url).pathname) || '?'; } catch { return path.basename(String(url)) || '?'; }
}

/** LoAF 脚本 → 「at 函数 (文件:位置)」栈帧, 按耗时降序, 给上报的 stack 用 */
export function longFrameToStack(scripts: LongFrameScript[] | undefined): string {
  return (scripts ?? [])
    .slice()
    .sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0))
    .slice(0, 10)
    .map((s) => `at ${s.sourceFunctionName || s.invoker || '(anonymous)'} (${scriptFile(s.sourceURL)}:${s.sourceCharPosition ?? 0}) [${Math.round(s.duration ?? 0)}ms]`)
    .join('\n');
}

export function sanitizeLongFrame(raw: unknown): LongFramePayload | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const duration = Number(r.duration);
  if (!Number.isFinite(duration) || duration <= 0) return null;
  const num = (v: unknown) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : undefined);
  const str = (v: unknown, n: number) => (typeof v === 'string' ? v.slice(0, n) : undefined);
  const scripts = Array.isArray(r.scripts) ? r.scripts.slice(0, 20).map((s: any) => ({
    invoker: str(s?.invoker, 120),
    invokerType: str(s?.invokerType, 40),
    sourceURL: scriptFile(str(s?.sourceURL, 500)),
    sourceFunctionName: str(s?.sourceFunctionName, 120),
    sourceCharPosition: num(s?.sourceCharPosition),
    duration: num(s?.duration),
    forcedStyleAndLayoutDuration: num(s?.forcedStyleAndLayoutDuration),
  })) : [];
  return {
    duration: Math.round(duration),
    blockingDuration: num(r.blockingDuration),
    styleAndLayoutDuration: num(r.styleAndLayoutDuration),
    scripts,
    route: str(r.route, 120)?.split('?')[0],
  };
}

interface ElectronLike {
  app: { on(event: string, listener: (...args: any[]) => void): unknown };
  BrowserWindow: { getAllWindows(): any[] };
  ipcMain: { on(channel: string, listener: (...args: any[]) => void): unknown };
}

/**
 * 装上三类记录。只在主进程装一次; 任何一步失败都不能挡住启动。
 * reporter 可空 (上报器装不上时照样写本地日志)。
 */
export function installHangMonitor(electron: ElectronLike, reporter: Pick<CrashReporter, 'reportHang'> | null): void {
  const report = (p: Parameters<CrashReporter['reportHang']>[0]) => {
    try { reporter?.reportHang(p); } catch { /* ignore */ }
  };

  /* ── 最近的 IPC 通道 (只记名字), 主进程卡顿时带上 ── */
  const recentIpc: string[] = [];
  const noteIpc = (channel: unknown) => {
    if (typeof channel !== 'string') return;
    recentIpc.push(channel);
    if (recentIpc.length > 12) recentIpc.shift();
  };

  /* ── 1. 窗口未响应 / 恢复 ── */
  const watched = new WeakSet<object>();
  const watchWindow = (win: any) => {
    if (!win || watched.has(win)) return;
    watched.add(win);
    let since = 0;
    try {
      win.webContents?.on?.('ipc-message', (_e: unknown, channel: unknown) => noteIpc(channel));
      win.webContents?.on?.('ipc-message-sync', (_e: unknown, channel: unknown) => noteIpc(`sync:${String(channel)}`));
    } catch { /* ignore */ }
    win.on('unresponsive', async () => {
      since = Date.now();
      const route = (() => { try { return new URL(win.webContents.getURL()).hash.split('?')[0].slice(0, 120); } catch { return ''; } })();
      let stack: string | undefined;
      try {
        const frame = win.webContents?.mainFrame;
        if (frame && typeof frame.collectJavaScriptCallStack === 'function') {
          stack = await Promise.race([
            frame.collectJavaScriptCallStack() as Promise<string | void>,
            new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), STACK_TIMEOUT_MS)),
          ]) || undefined;
        }
      } catch { /* 实验接口, 拿不到就算了 */ }
      appendHangLog({ type: 'window-unresponsive', route, recentIpc: [...recentIpc], stack: stack?.split('\n').slice(0, 40) });
      /* 当下就入队 (落盘), 用户关掉程序也能下次启动补发 */
      report({ message: '窗口未响应', stack, durationMs: 5000, role: 'renderer' });
    });
    win.on('responsive', () => {
      if (!since) return;
      const durationMs = Date.now() - since;
      since = 0;
      appendHangLog({ type: 'window-recovered', durationMs });
    });
  };
  try {
    for (const w of electron.BrowserWindow.getAllWindows()) watchWindow(w);
    electron.app.on('browser-window-created', (_e: unknown, win: unknown) => watchWindow(win));
  } catch { /* ignore */ }

  /* ── 2. 渲染进程自报的长帧 ── */
  try {
    electron.ipcMain.on('hang:long-frame', (_e: unknown, raw: unknown) => {
      const frame = sanitizeLongFrame(raw);
      if (!frame) return;
      appendHangLog({ type: 'renderer-long-frame', ...frame });
      if (frame.duration >= RENDERER_FRAME_REPORT_MS) {
        const top = frame.scripts?.slice().sort((a, b) => (b.duration ?? 0) - (a.duration ?? 0))[0];
        report({
          message: `界面一帧卡住${top ? `: ${top.sourceFunctionName || top.invoker || '?'}` : ''}`,
          stack: longFrameToStack(frame.scripts) || undefined,
          durationMs: frame.duration,
          role: 'renderer',
        });
      }
    });
  } catch { /* ignore */ }

  /* ── 3. 主进程事件循环卡顿 ── */
  /* 3a. 每个 IPC 处理函数的同步耗时 (12-03): 只有通道名分不出是谁卡的 —— 4 秒一次的轮询会把
   *     「最近 IPC」挤满。包一层量同步部分 (async 函数在第一个 await 前的那段), ≥ 30ms 的记下来,
   *     卡顿时把落在卡顿窗口里的带上。 */
  const slowSync: Array<{ ch: string; ms: number; at: number }> = [];
  installIpcTiming(electron.ipcMain, (ch, ms) => {
    slowSync.push({ ch, ms: Math.round(ms), at: Date.now() });
    if (slowSync.length > 20) slowSync.shift();
  });
  /* 3b. 第一次卡顿后开 60 秒低频 CPU 采样 (1ms 间隔太重, 用 10ms), 窗口内再卡就把最耗时的函数记下来;
   *     一小时最多开一次, 平时零开销。 */
  const profiler = createLagProfiler();

  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now();
    const lag = now - last - MAIN_LAG_SAMPLE_MS;
    last = now;
    if (lag < MAIN_LAG_WARN_MS) return;
    /* 睡眠 / 合盖 / 改系统时间会让定时器「迟到」几分钟 —— 不是卡顿 */
    if (lag > MAIN_LAG_IGNORE_MS) return;
    const windowStart = now - lag - MAIN_LAG_SAMPLE_MS - 50;
    const culprits = slowSync.filter((s) => s.at >= windowStart).sort((a, b) => b.ms - a.ms).slice(0, 5);
    appendHangLog({ type: 'main-loop-lag', lagMs: lag, slowIpc: culprits, recentIpc: [...new Set(recentIpc)] });
    profiler.onLag(lag);
    if (lag >= RENDERER_FRAME_REPORT_MS) {
      /* 上报只带最耗时的那个处理函数 (没有就最后一条 IPC) 当「栈」: 去重键按它分组 */
      const top = culprits[0];
      const lastIpc = recentIpc[recentIpc.length - 1];
      report({
        message: '主进程卡住',
        stack: top ? `at ipc ${top.ch} [${top.ms}ms sync]` : lastIpc ? `at ipc ${lastIpc}` : undefined,
        durationMs: lag,
        role: 'main',
      });
    }
  }, MAIN_LAG_SAMPLE_MS);
  (timer as { unref?: () => void }).unref?.();
}

const SLOW_SYNC_MS = 30;

/** 包住 ipcMain.handle / on, 量处理函数同步跑了多久。removeListener / off 用原函数也能摘掉。 */
export function installIpcTiming(ipcMain: any, onSlow: (channel: string, ms: number) => void): void {
  try {
    if (!ipcMain || ipcMain.__neoxTimed) return;
    ipcMain.__neoxTimed = true;
    const wrap = (channel: string, fn: (...a: any[]) => any) => function timed(this: unknown, ...args: any[]) {
      const t0 = performance.now();
      try { return fn.apply(this, args); } finally {
        const ms = performance.now() - t0;
        if (ms >= SLOW_SYNC_MS) { try { onSlow(channel, ms); } catch { /* ignore */ } }
      }
    };
    const wrapped = new WeakMap<object, Map<string, (...a: any[]) => any>>();
    const origHandle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel: string, fn: (...a: any[]) => any) => origHandle(channel, wrap(channel, fn));
    const origOn = ipcMain.on.bind(ipcMain);
    ipcMain.on = (channel: string, fn: (...a: any[]) => any) => {
      const w = wrap(String(channel), fn);
      let m = wrapped.get(fn);
      if (!m) { m = new Map(); wrapped.set(fn, m); }
      m.set(String(channel), w);
      return origOn(channel, w);
    };
    ipcMain.addListener = ipcMain.on;
    const origRemove = ipcMain.removeListener.bind(ipcMain);
    ipcMain.removeListener = (channel: string, fn: (...a: any[]) => any) => {
      const w = wrapped.get(fn)?.get(String(channel));
      return origRemove(channel, w ?? fn);
    };
    ipcMain.off = ipcMain.removeListener;
  } catch { /* 包不上就不量 */ }
}

const PROFILE_WINDOW_MS = 60_000;
const PROFILE_COOLDOWN_MS = 60 * 60_000;

/** 卡顿后的短时 CPU 采样: 第一次卡 → 开; 采样窗口内再卡 → 停下, 按自身耗时记前 12 个函数 */
function createLagProfiler(): { onLag(lag: number): void } {
  let session: any = null;
  let startedAt = 0;
  let lastRun = 0;
  let stopTimer: ReturnType<typeof setTimeout> | null = null;
  const post = (method: string, params?: object) => new Promise<any>((resolve, reject) => {
    session.post(method, params ?? {}, (err: unknown, res: unknown) => (err ? reject(err) : resolve(res)));
  });
  const stop = async (lag?: number) => {
    if (!session) return;
    if (stopTimer) { clearTimeout(stopTimer); stopTimer = null; }
    const s = session;
    try {
      const { profile } = await post('Profiler.stop');
      if (lag !== undefined) appendHangLog({ type: 'main-cpu-profile', lagMs: lag, top: topSelfTime(profile, 12) });
    } catch { /* ignore */ }
    try { s.disconnect(); } catch { /* ignore */ }
    session = null;
  };
  return {
    onLag(lag: number) {
      const now = Date.now();
      if (session) { if (now - startedAt > 500) void stop(lag); return; }
      if (now - lastRun < PROFILE_COOLDOWN_MS) return;
      lastRun = now;
      void (async () => {
        try {
          const inspector = await import('node:inspector');
          session = new inspector.Session();
          session.connect();
          await post('Profiler.enable');
          await post('Profiler.setSamplingInterval', { interval: 10_000 });
          await post('Profiler.start');
          startedAt = Date.now();
          stopTimer = setTimeout(() => { void stop(); }, PROFILE_WINDOW_MS);
          (stopTimer as { unref?: () => void }).unref?.();
        } catch { try { session?.disconnect(); } catch { /* ignore */ } session = null; }
      })();
    },
  };
}

/** V8 CPU profile → 自身耗时最多的函数 (函数名 文件:行 ms), 文件只留文件名 */
export function topSelfTime(profile: any, n: number): Array<{ fn: string; at: string; ms: number }> {
  const nodes: any[] = profile?.nodes ?? [];
  const samples: number[] = profile?.samples ?? [];
  const deltas: number[] = profile?.timeDeltas ?? [];
  const byId = new Map<number, any>(nodes.map((x) => [x.id, x]));
  const self = new Map<string, { fn: string; at: string; us: number }>();
  for (let i = 0; i < samples.length; i++) {
    const node = byId.get(samples[i]);
    const cf = node?.callFrame;
    if (!cf || cf.functionName === '(idle)' || cf.functionName === '(program)') continue;
    const at = `${path.basename(cf.url || '') || '?'}:${(cf.lineNumber ?? 0) + 1}`;
    const key = `${cf.functionName}@${at}`;
    const e = self.get(key) ?? { fn: cf.functionName || '(anonymous)', at, us: 0 };
    e.us += deltas[i + 1] ?? deltas[i] ?? 0;
    self.set(key, e);
  }
  return [...self.values()].sort((a, b) => b.us - a.us).slice(0, n).map((e) => ({ fn: e.fn, at: e.at, ms: Math.round(e.us / 1000) }));
}
