
import path from 'node:path';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import { getWorkspaceRootFromContext } from '@mevrel/kernel/tools/workspaceContext.js';
import { publishBrowserVisual } from '@mevrel/platform/shared/computerPointerBus.js';
import { getBrowserSession } from './browserSession.js';
import { getBrowserManager } from './browserManager.js';
import { findChromeExecutable, resolveProfileDir, resolveProxyFromEnv, DEFAULT_CHROME_ARGS, browserBrandOf } from './chromeLauncher.js';
import { readDailyLoginsConfig, syncDailyLogins } from './dailyLogins.js';
import { isLocalOnlyUrl, noteLaunchTarget, takeLaunchTarget } from './launchTarget.js';
import { requestHeadlessBrowser, requestVisibleBrowser, resetBrowserVisibility, wantsVisibleBrowser } from './browserVisibility.js';
import { applyViewAction, captureViewFrame, type ViewAction, type ViewFrame } from './agentBrowserView.js';

const TAG = 'HOSTED_CHROME';

export type BrowserControlOp = 'status' | 'ensure' | 'shutdown' | 'focus' | 'dock' | 'setOwner' | 'view' | 'act';
export interface BrowserControlOpts {
  workspacePath?: string;
  /** 右栏画面的 CSS 尺寸 —— 无头时把页面视口设成一样大 */
  viewport?: { width: number; height: number };
  /** view: 右栏手上那帧的序号 —— 给了就等到有新帧再回 (推流) */
  since?: number;
  action?: ViewAction;
  /** setOwner: 人工接管 / 交还 Agent */
  owner?: 'agent' | 'user';
}

export interface BrowserControlResult {
  ok: boolean;
  running: boolean;
  browser: string;
  executable?: string | null;
  userDataDir?: string | null;
  error?: string;
  /** 现在这个 Chrome 没有窗口 (Agent 后台在用) */
  headless?: boolean;
  frame?: ViewFrame | null;
}

/** 桌面宿主标记 —— 由宿主在创建 runtime 前设置, worker 继承。 */
export function isDesktopBrowserHost(): boolean {
  return process.env.NEOX_BROWSER_HOST === 'desktop';
}

let consentResolver: (() => Promise<boolean>) | null = null;

export function setDailyLoginsConsentResolver(fn: (() => Promise<boolean>) | null): void {
  consentResolver = fn;
}

async function resolveReuseLogins(): Promise<boolean> {
  const target = takeLaunchTarget();
  if (isLocalOnlyUrl(target) && readDailyLoginsConfig().reuseDailyLogins !== true) {
    cliLogger.info(TAG, 'daily sign-ins: first page is local, not asking this launch');
    return false;
  }
  if (consentResolver) {
    try { return (await consentResolver()) === true; } catch { return false; }
  }
  return readDailyLoginsConfig().reuseDailyLogins === true;
}

function sameDir(a?: string, b?: string): boolean {
  if (!a || !b) return !a && !b;
  const na = path.resolve(a);
  const nb = path.resolve(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

class HostedChrome {
  private installed = false;
  private defaultWorkspace: string | undefined;
  private currentWorkspace: string | undefined;
  private currentExecutable: string | null = null;
  private currentUserDataDir: string | null = null;
  private ensurePromise: Promise<void> | null = null;
  private shutdownPromise: Promise<void> | null = null;
  private generation = 0;
  private readonly webSurfaceOpens = new Map<string, Promise<void>>();
  private lastReuseLogins: boolean | null = null;
  private carryReuseLogins: boolean | null = null;

  /** 装到本线程的 BrowserSession 上。幂等。 */
  install(opts: { workDir?: string } = {}): void {
    if (opts.workDir) this.defaultWorkspace = opts.workDir;
    if (this.installed) return;
    this.installed = true;
    const session = getBrowserSession();
    session.registerLauncher(() => this.ensure());
    session.on((ev) => {
      if (ev.type === 'surface:open') {
        void this.openWebSurface(ev.surfaceId, ev.url).catch((err: any) =>
          cliLogger.warn(TAG, `surface:open failed: ${err?.message ?? err}`));
      }
      /* session:close 故意不关 Chrome —— 用户定的: 一轮结束保活, 复用登录态和页面
       * (agent 用 browser_close_surface / 用户点卡片「关闭」才关)。 */
    });
    cliLogger.info(TAG, `installed (workspace=${this.defaultWorkspace ?? '-'})`);
  }

  isRunning(): boolean {
    return getBrowserManager().hasOwnedContext();
  }

  status(): BrowserControlResult {
    const executable = this.currentExecutable ?? findChromeExecutable();
    return {
      ok: true,
      running: this.isRunning(),
      browser: browserBrandOf(executable),
      executable: this.currentExecutable,
      userDataDir: this.currentUserDataDir,
    };
  }

  private emitStatus(running = this.isRunning()): void {
    const mgr = getBrowserManager();
    const s = getBrowserSession().getState();
    publishBrowserVisual({
      kind: 'status',
      ts: Date.now(),
      running,
      headless: running ? mgr.isOwnedHeadless() : !wantsVisibleBrowser(),
      browser: browserBrandOf(this.currentExecutable ?? findChromeExecutable()),
      url: running ? (mgr.activePageUrl() ?? undefined) : undefined,
      active: s.isOpen,
      controlOwner: s.owner,
      sessionId: s.agentSessionId,
    });
  }

  private snapshotTabs(): { urls: string[]; activeIndex: number } {
    const mgr = getBrowserManager();
    const pages = mgr.ownedPages().filter((p) => !p.isClosed() && p.url() && p.url() !== 'about:blank');
    const urls = pages.map((p) => p.url());
    const activeUrl = mgr.activePageUrl();
    const idx = activeUrl ? urls.lastIndexOf(activeUrl) : urls.length - 1;
    return { urls, activeIndex: idx >= 0 ? idx : Math.max(0, urls.length - 1) };
  }

  private async restoreTabs(snap: { urls: string[]; activeIndex: number }): Promise<void> {
    if (!snap.urls.length) return;
    const mgr = getBrowserManager();
    const opened: Array<import('playwright-core').Page> = [];
    for (let i = 0; i < snap.urls.length; i++) {
      const url = snap.urls[i]!;
      if (i === 0) {
        const p = await mgr.resolvePage('default', { createIfMissing: true, initialUrl: url }).catch(() => null);
        if (p) opened.push(p);
      } else {
        const p = await mgr.newOwnedPage(url).catch(() => null);
        if (p) opened.push(p);
      }
    }
    const target = opened[snap.activeIndex] ?? opened.at(-1);
    if (target && !target.isClosed()) {
      mgr.bindSurfacePage('default', target);
      await target.bringToFront().catch(() => {});
    }
  }

  /** 幂等启动: 已在就返; 项目变了关旧起新 (profile 按项目隔离)。 */
  async ensure(workspacePath?: string): Promise<void> {
    if (this.shutdownPromise) await this.shutdownPromise;
    const workspace = workspacePath ?? getWorkspaceRootFromContext() ?? this.defaultWorkspace;
    if (this.ensurePromise) {
      await this.ensurePromise;
      return this.ensure(workspace);
    }
    if (this.isRunning() && !sameDir(this.currentWorkspace, workspace)) {
      cliLogger.info(TAG, `workspace 切换 (${this.currentWorkspace} → ${workspace}), 重启 Chrome`);
      await this.shutdown();
      return this.ensure(workspace);
    }
    /* 模式切换: 无头 ⇄ 有窗 (同一 profile, 登录态不丢; 由 focus/dock 负责恢复所有标签) */
    const headless = !wantsVisibleBrowser();
    if (this.isRunning() && getBrowserManager().isOwnedHeadless() !== headless) {
      cliLogger.info(TAG, `${headless ? 'visible → headless' : 'headless → visible'}, 重启 Chrome 切换宿主模式`);
      this.carryReuseLogins = this.lastReuseLogins;
      await this.shutdown();
      return this.ensure(workspace);
    }
    if (this.isRunning()) return;

    const generation = this.generation;
    this.ensurePromise = (async () => {
      const executable = findChromeExecutable();
      if (!executable) {
        throw new Error('Chrome/Chromium/Edge/Brave not found. 请安装 Google Chrome (推荐), 或用 NEOX_CHROME_PATH 指定浏览器可执行文件路径.');
      }
      const profileDir = resolveProfileDir(workspace);
      const proxy = resolveProxyFromEnv();
      const carried = this.carryReuseLogins;
      this.carryReuseLogins = null;
      const reuseLogins = carried ?? await resolveReuseLogins();
      this.lastReuseLogins = reuseLogins;
      if (generation !== this.generation) throw new Error('Chrome startup cancelled by shutdown');
      cliLogger.info(TAG, `launching Chrome · profile=${profileDir} · proxy=${proxy?.server ?? 'system-default'} · dailyLogins=${reuseLogins}`);
      const manager = getBrowserManager();
      await manager.launchOwned({
        executablePath: executable,
        profileDir,
        headless,
        args: DEFAULT_CHROME_ARGS,
        proxy: proxy ?? undefined,
        realKeychain: reuseLogins,
        prepareProfile: reuseLogins ? (reservedDir) => {
          const r = syncDailyLogins({
            executablePath: executable,
            agentProfileDir: reservedDir,
            config: { ...readDailyLoginsConfig(), reuseDailyLogins: true },
          });
          if (!r.ok) cliLogger.warn(TAG, `daily sign-ins not synced: ${r.reason}`);
        } : undefined,
        onClosed: () => {
          cliLogger.info(TAG, 'Chrome closed (context close event)');
          resetBrowserVisibility();
          this.currentExecutable = null;
          this.currentUserDataDir = null;
          this.webSurfaceOpens.clear();
          this.emitStatus(false);
        },
      });
      if (generation !== this.generation) throw new Error('Chrome startup cancelled by shutdown');
      const userDataDir = manager.getOwnedProfileDir();
      if (!userDataDir) throw new Error('Chrome closed before startup completed');
      this.currentWorkspace = workspace;
      this.currentExecutable = executable;
      this.currentUserDataDir = userDataDir;
      cliLogger.info(TAG, `Chrome ready · profile=${userDataDir}`);
      this.emitStatus(true);
      /* 起完提到前台 —— 否则窗口压在用户自己的 Chrome 后面, 用户看不见 agent 在干什么。
       * 只在启动这一次, 后续每步不抢焦点。无头没有窗口可提 */
      if (!headless) await manager.bringOwnedToFront().catch(() => {});
    })().finally(() => {
      this.ensurePromise = null;
    });
    return this.ensurePromise;
  }

  /** open_surface({kind:'web'}) 的落地: 确保 Chrome 在, 按 surfaceId 建 tab + goto。
   * 默认保持当前宿主模式（无头时直接渲染到右栏内嵌浏览器，不强行弹系统 Chrome 窗口；
   * 只有用户点「弹出独立窗口」或显式 browser_navigate(visible:true) 才切有窗）。 */
  openWebSurface(surfaceId: string, url: string): Promise<void> {
    const inflight = this.webSurfaceOpens.get(surfaceId);
    if (inflight) return inflight;
    const task = (async () => {
      noteLaunchTarget(url);
      await this.ensure();
      await getBrowserManager().resolvePage(surfaceId, { createIfMissing: true, initialUrl: url });
      this.emitStatus(true);
    })();
    this.webSurfaceOpens.set(surfaceId, task);
    task.catch(() => this.webSurfaceOpens.delete(surfaceId));
    return task;
  }

  /** 「弹出独立窗口」: 无头 → 有窗 (同 profile, 完整保留全部已开标签页与当前激活标签); 已有窗就提到前台 */
  async focus(): Promise<void> {
    const mgr = getBrowserManager();
    if (this.isRunning() && mgr.isOwnedHeadless()) {
      const snap = this.snapshotTabs();
      requestVisibleBrowser();
      await this.ensure(this.currentWorkspace);
      await this.restoreTabs(snap);
      this.emitStatus(true);
    } else if (!this.isRunning()) {
      requestVisibleBrowser();
      await this.ensure(this.currentWorkspace);
    }
    if (this.isRunning()) await mgr.bringOwnedToFront().catch(() => {});
  }

  /** 「收回右侧内嵌」: 有窗 → 无头 (同 profile, 完整保留全部已开标签页与当前激活标签) */
  async dock(): Promise<void> {
    const mgr = getBrowserManager();
    if (this.isRunning() && !mgr.isOwnedHeadless()) {
      const snap = this.snapshotTabs();
      requestHeadlessBrowser();
      await this.ensure(this.currentWorkspace);
      await this.restoreTabs(snap);
      this.emitStatus(true);
      return;
    }
    requestHeadlessBrowser();
    this.emitStatus(this.isRunning());
  }

  /** 右栏内嵌浏览器一键切换控制权（「我来操作」 / 「交还 Agent」） */
  setOwner(owner: 'agent' | 'user'): void {
    getBrowserSession().setControlOwner(owner);
    this.emitStatus(this.isRunning());
  }

  async shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.generation++;
    this.webSurfaceOpens.clear();
    const pendingEnsure = this.ensurePromise;
    this.shutdownPromise = (async () => {
      await getBrowserManager().disconnect();
      await pendingEnsure?.catch(() => {});
      this.currentWorkspace = undefined;
      this.currentExecutable = null;
      this.currentUserDataDir = null;
      getBrowserSession().reset();
      this.emitStatus(false);
      cliLogger.info(TAG, 'Chrome shut down');
    })().finally(() => {
      this.shutdownPromise = null;
    });
    return this.shutdownPromise;
  }

  /** 宿主 UI (外置 Chrome 卡片 / browser-tool IPC) 的统一入口 —— 经 runtime bridge 调到这里。 */
  async control(op: BrowserControlOp, opts: BrowserControlOpts = {}): Promise<BrowserControlResult> {
    try {
      if (op === 'ensure') await this.ensure(opts.workspacePath);
      else if (op === 'shutdown') await this.shutdown();
      else if (op === 'focus') await this.focus();
      else if (op === 'dock') await this.dock();
      else if (op === 'setOwner' && (opts.owner === 'agent' || opts.owner === 'user')) this.setOwner(opts.owner);
      else if (op === 'view') {
        const frame = this.isRunning() ? await captureViewFrame(opts.viewport, opts.since) : null;
        return { ...this.status(), headless: getBrowserManager().isOwnedHeadless(), frame };
      } else if (op === 'act' && opts.action) {
        /* 右栏里没开过浏览器就输网址 —— 先在后台起一个 */
        if (!this.isRunning()) await this.ensure(opts.workspacePath);
        await applyViewAction(opts.action);
        return { ...this.status(), headless: getBrowserManager().isOwnedHeadless() };
      }
      return { ...this.status(), headless: getBrowserManager().isOwnedHeadless() };
    } catch (err: any) {
      return { ...this.status(), ok: false, error: String(err?.message ?? err) };
    }
  }
}

let instance: HostedChrome | null = null;
export function getHostedChrome(): HostedChrome {
  if (!instance) instance = new HostedChrome();
  return instance;
}

/**
 * 桌面端两个 runtime 入口 (worker: runtimeWorkerEntry / 进程内: localRuntimeAdapter) 建好 bridge
 * 后调一次: 桌面宿主下把 Chrome 装到本线程, 并给 bridge 挂上 browserControl (宿主 UI 经它操作)。
 * CLI 没设 NEOX_BROWSER_HOST, 不装, 照旧默认启动器。
 */
export function attachHostedChrome(bridge: { browserControl?: unknown }, workDir: string): void {
  if (!isDesktopBrowserHost()) return;
  const chrome = getHostedChrome();
  chrome.install({ workDir });
  bridge.browserControl = (op: BrowserControlOp, opts?: BrowserControlOpts) => chrome.control(op, opts ?? {});
}
