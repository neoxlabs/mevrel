/**
 * Agent Hub IPC —— Surface 里「Agent Hub」那一页用
 *
 *   agentHub:list      本机各 Agent: 装没装 / 版本 / 账号 / 模型 / Hub 设置 (refresh=true 重新探测)
 *   agentHub:set       改一个 Agent 的 Hub 设置 (开关 / 模型 / 配置档 / 隔离)
 */

import { ipcMain } from 'electron';

function capped<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p.catch(() => fallback), new Promise<T>((r) => { const t = setTimeout(() => r(fallback), ms); t.unref?.(); })]);
}
const timeoutBalance = () => ({ ok: false as const, error: '查询超时, 点刷新再试', at: Date.now() });

/** O-05 DeepSeek 官方账号余额缓存 5 分钟 (只存结果数字, 不存 token) */
let dshAccountCache: { at: number } & Record<string, unknown> | null = null;
/** O-08 Kimi 订阅额度缓存 2 分钟 */
let kimiQuotaCache: { at: number } & Record<string, unknown> | null = null;

export function registerAgentHubIpcHandlers(): void {
  /* agy 用量扫描读库交给工作线程 (同步 better-sqlite3 在主进程里会冻住窗口) */
  void import('../services/agyScanHost.js').then((m) => m.installAgyScanWorker()).catch(() => {});
  ipcMain.handle('agentHub:list', async (_e, opts?: { refresh?: boolean }) => {
    if (opts?.refresh) {
      const { __resetDetectCache } = await import('../../../plugins/externalAgent/runner.js');
      __resetDetectCache();
      if (process.platform === 'win32') (await import('../../../agentHub/windowsStoreApps.js')).clearStoreAppCache();
    }
    const { hubStatus } = await import('../../../agentHub/status.js');
    const list = await hubStatus();
    /* 列表上「在跑几个」: 本机进程里数 (用户自己在终端开的也算); 一次 ps 数全部 */
    const { countAgentProcessesAsync } = await import('../../../agentHub/agentProfile.js');
    const counts = await countAgentProcessesAsync();
    /* B-08 多账号的家: logo 角上挂默认账号的头像字母 */
    const { listAccounts } = await import('../../../director/vendors.js');
    const { accountEmail } = await import('../../../agentHub/agentProfile.js');
    const badge = (id: string) => {
      const vendor = id === 'codex' ? 'codex' : id === 'claude_code' ? 'claude' : null;
      if (!vendor) return undefined;
      const all = listAccounts(vendor);
      if (all.length < 2) return undefined;
      const p = all.find((x) => x.preferred) ?? all[0];
      const name = p.label ?? accountEmail(id, p.configDir) ?? p.configDir.replace(/^.*[\\/]\.?/, '');
      return { initial: name.slice(0, 1).toUpperCase(), name, count: all.length };
    };
    const { egressDrift, peekEgressDenied } = await import('../../../agentHub/egressWatch.js');
    /* H-03 额度快满 (≥80%): 默认账号最近一次看到的额度 (账本 / 实时额度缓存, 取新的), 不为列表现问 */
    const { readLedger, latestRateLimits } = await import('../../../director/ledger.js');
    const { peekLiveQuota } = await import('../../../agentHub/liveQuota.js');
    const { hotWindow, newerLimits } = await import('../../../agentHub/quotaHot.js');
    let recent: ReturnType<typeof readLedger> | null = null;
    const quotaHot = (id: string) => {
      const vendor = id === 'codex' ? 'codex' : id === 'claude_code' ? 'claude' : null;
      if (!vendor) return undefined;
      const acc = listAccounts(vendor).find((x) => x.preferred);
      if (!acc) return undefined;
      recent ??= readLedger({ since: Date.now() - 8 * 86_400_000 });
      const live = vendor === 'codex' ? peekLiveQuota('codex', acc.configDir) : null;
      const rl = newerLimits(latestRateLimits(recent, acc.id), live && live.ok && 'rateLimits' in live ? live.rateLimits : null);
      return hotWindow(rl) ?? undefined;
    };
    return list.map((a: { id: string }) => ({ ...a, procs: counts[a.id] ?? 0, accountBadge: badge(a.id), egressDrift: egressDrift(a.id, { passive: true }) ?? undefined, quotaHot: quotaHot(a.id),
      /* L-12 出口在禁止地区 (严格被动：只读已有缓存，绝不主动外网探测) */
      egressDenied: (a as { installed?: boolean }).installed ? peekEgressDenied(a.id, { passive: true }) ?? undefined : undefined }));
  });

  /* 打开这家的桌面客户端 (M-02: 包名表 agentApps 里写死的, 不收任意路径; 再退回 hostPaths 推出来的 .app) */
  ipcMain.handle('agentHub:openApp', async (_e, id: unknown, configDir?: unknown) => {
    if (typeof id !== 'string') return { ok: false };
    const { findAgentDesktop } = await import('../../../agentHub/agentApps.js');
    const { hubAgent } = await import('../../../agentHub/catalog.js');
    const exe = hubAgent(id)?.def.hostPaths?.[0];
    const app = await findAgentDesktop(id) ?? (process.platform === 'darwin' && exe ? /^(.*?\.app)\//.exec(exe)?.[1] : undefined);
    if (!app) return { ok: false };
    if (id === 'codex' && process.platform === 'darwin') {
      const v = await import('../../../director/vendors.js');
      const path = await import('node:path');
      const os = await import('node:os');
      const dir = typeof configDir === 'string' && configDir ? configDir : v.preferredAccount('codex').configDir;
      const acc = v.listAccounts('codex').find((a) => path.resolve(a.configDir) === path.resolve(dir));
      if (acc && !acc.isDefault) {
        const { netEnv } = await import('../../../agentHub/accountNet.js');
        const env = { CODEX_HOME: acc.configDir, ...Object.fromEntries(Object.entries(netEnv('codex', acc.configDir)).filter(([, x]) => x !== '')) };
        const dataDir = path.join(os.homedir(), 'Library', 'Application Support', `Codex-${path.basename(acc.configDir).replace(/^\./, '')}`);
        const { execFile } = await import('node:child_process');
        return new Promise((resolve) => execFile('open', ['-n', '-a', app, ...Object.entries(env).flatMap(([k, x]) => ['--env', `${k}=${x}`]), '--args', `--user-data-dir=${dataDir}`], { timeout: 10_000 },
          (err) => resolve({ ok: !err, error: err?.message })));
      }
    }
    if (process.platform === 'win32') {
      const { openPackagedApp, storeUri } = await import('../../../agentHub/windowsStoreApps.js');
      if (app.startsWith(storeUri(''))) return openPackagedApp(id, app);
    }
    const { shell } = await import('electron');
    const err = await shell.openPath(app);
    return { ok: !err, error: err || undefined };
  });

  /* ── Director: 一处看全 / 一键装 / 一键登 / 常用网络 ─────────────────────── */

  /* 探测各家要 2~3 秒 (装没装 / 登没登 / 额度): 30 秒内直接给缓存; 10 分钟内先给旧的、后台刷新; 再老的才等。
   * 调度页 / 模型选择器的 Director 面板 / 用量页都调它, 来回切不再每次等 */
  let ovCache: { at: number; data: unknown } | null = null;
  let ovLoading: Promise<unknown> | null = null;
  const refreshOverview = () => (ovLoading ??= import('../../../director/overview.js')
    .then(({ directorOverview }) => directorOverview())
    .then((data) => { ovCache = { at: Date.now(), data }; return data; })
    .finally(() => { ovLoading = null; }));
  ipcMain.handle('director:overview', async () => {
    const age = ovCache ? Date.now() - ovCache.at : Infinity;
    if (age < 30_000) return ovCache!.data;
    if (age < 10 * 60_000) { void refreshOverview().catch(() => {}); return ovCache!.data; }
    return refreshOverview();
  });

  /* Director 总控配置: 模型选择器顶上的开关 + Agent Hub「调度」页; 补丁里认不出的字段 / 非法值丢掉 (settings.normalize) */
  ipcMain.handle('director:settings', async (_e, patch?: Record<string, unknown>) => {
    const s = await import('../../../director/settings.js');
    const keys = Object.keys(s.DIRECTOR_DEFAULTS);
    const p = patch && typeof patch === 'object' ? Object.fromEntries(Object.entries(patch).filter(([k]) => keys.includes(k))) : {};
    if (!Object.keys(p).length) return s.readDirectorSettings();
    const next = s.writeDirectorSettings(p as never);
    /* 「同时最多」调大 / 关掉 Director: 排着的马上能进 */
    if ('maxParallel' in p || 'enabled' in p) (await import('../../../agentHub/runSlots.js')).recheckSlots();
    return next;
  });

  /* 11-29 方案 (分工 + 规则, 可给多个项目共用): 调度页跟 Agent 的 director_roster 工具读写同一份 plans.json。
   * 一次请求可带一个动作; 回: 全部方案 + 项目绑定 + 默认规则 (= 全局设置) + 谁在跑 + 本机能加哪些 Agent */
  ipcMain.handle('director:plans', async (_e, req?: {
    saveRoles?: { id: string; roster: unknown }; create?: { name: string; from?: string }; rename?: { id: string; name: string };
    remove?: string; bind?: { repo: string; id: string | null }; rules?: { id: string; patch: Record<string, unknown> };
  }) => {
    const P = await import('../../../director/plans.js');
    const R = await import('../../../director/roster.js');
    const S = await import('../../../director/settings.js');
    let s = P.readPlans();
    let created: string | undefined;
    let changed = true;
    if (req?.saveRoles) s = P.setPlanRoles(s, req.saveRoles.id, R.normalizeRoster(req.saveRoles.roster), 'user');
    else if (req?.create) {
      const r = P.createPlan(s, req.create.name, req.create.from, S.readDirectorSettings());
      if ('error' in r) return { error: r.error };
      s = r.store; created = r.plan.id;
    } else if (req?.rename) s = P.renamePlan(s, req.rename.id, req.rename.name);
    else if (typeof req?.remove === 'string') s = P.deletePlan(s, req.remove);
    else if (req?.bind) s = P.bindProject(s, req.bind.repo, req.bind.id);
    else if (req?.rules) {
      /* 值先过一遍设置的校验 (非法的丢掉), 只留规则那几项 */
      const keys = P.RULE_KEYS as readonly string[];
      const patch = Object.fromEntries(Object.entries(req.rules.patch ?? {}).filter(([k]) => keys.includes(k)));
      const checked = S.normalizeDirectorSettings({ ...S.readDirectorSettings(), ...patch });
      const clean = Object.fromEntries(Object.keys(patch).map((k) => [k, (checked as Record<string, unknown>)[k]]));
      if (req.rules.id === P.DEFAULT_PLAN_ID) S.writeDirectorSettings(clean as never);
      else s = P.setPlanRules(s, req.rules.id, clean as never);
    } else changed = false;
    if (changed) s = P.writePlans(s);
    const base = S.readDirectorSettings();
    return {
      plans: s.plans, projects: s.projects, created,
      defaultRules: Object.fromEntries(P.RULE_KEYS.map((k) => [k, base[k]])),
      live: R.liveRuns(), agents: R.localAgents(),
    };
  });

  /* 「调度」页「你在对话里定的」: 各仓库记住的分工; remove = 删一条 */
  ipcMain.handle('director:pins', async (_e, req?: { remove?: { repo?: unknown; role?: unknown }; clear?: { repo?: unknown } }) => {
    /* 绑定名别用单字母: 出包后的动态导出检查按「绑定名.成员」全文扫, `l` 会撞上同文件别处的局部变量 l.loggedIn 误报 */
    const lineup = await import('../../../director/lineupTool.js');
    const r = req?.remove;
    if (r && typeof r.repo === 'string' && typeof r.role === 'string') lineup.removeProjectPin(r.repo, r.role);
    if (typeof req?.clear?.repo === 'string') lineup.clearRepoPins(req.clear.repo);
    return lineup.listProjectPins();
  });

  /* 「订阅」页: 每个账号 N 天汇总 + 按天柱 + 最近额度, 下面最近 50 次明细 (只读本机账本) */
  const usageDays = (v: unknown) => (typeof v === 'number' && v > 0 && v <= 90 ? Math.floor(v) : 7);
  /* 11-28 自定义范围: end = 范围最后一天 (那天任意时刻的毫秒); 窗口 = 以那天结尾的 days 个自然日。不传 / 在今天之后 = 今天 */
  const usageNow = (end: unknown, now = Date.now()) => {
    if (typeof end !== 'number' || !Number.isFinite(end) || end >= now) return now;
    const d = new Date(end); d.setHours(23, 59, 59, 999); return Math.min(d.getTime(), now);
  };
  /* 外部 Agent 账本 + Neox 自己的轮次 (F-11, 本机库 agent_turn_metrics; 读不到就只有账本) */
  /**
   * source = 'neox': 账本 (Neox 派出去的) + Neox 自己的轮次。
   * source = 'local' (默认, 11-26 用户「用量还是不准」): Codex / Claude Code 换成读它们本机的会话记录 —— 用户自己在终端里用的
   *   也算进来 (Neox 派的那些本来也写进了同一份会话记录, 不会重复); 其它几家本机没有可读的会话, 仍用账本; 再加 Neox 自己的轮次。
   */
  const usageRecords = async (days: number, now: number, source: 'local' | 'neox' = 'local') => {
    /* 按自然日: 今天 = 今天 0 点起, 7 天 = 含今天的 7 个自然日。本机记录按天聚合, 滚动 24 小时会把跨窗口的那天整天算进来
     * (11-26 独立重算对过: 滚动窗口多算 12%) */
    const day0 = new Date(now); day0.setHours(0, 0, 0, 0);
    const since = day0.getTime() - (days - 1) * 86_400_000;
    const { readLedger } = await import('../../../director/ledger.js');
    let records: import('../../../director/usageSummary.js').UsageRecord[] = readLedger({ since, until: now });
    let progress: import('../../../director/localUsage.js').ScanProgress | null = null;
    if (source === 'local') {
      const os = await import('node:os');
      const { neoxHome } = await import('@mevrel/kernel/platform/neoxHome.js');
      const { accountId, listAccounts } = await import('../../../director/vendors.js');
      const { readLocalUsage, discoverLocalAccounts, setLocalUsageCacheFile } = await import('../../../director/localUsage.js');
      setLocalUsageCacheFile(neoxHome('director', 'local-usage-cache.json'));
      const home = os.homedir();
      const accounts = [
        ...listAccounts('codex'), ...listAccounts('claude'), ...listAccounts('antigravity'),
        ...await discoverLocalAccounts(home, (v, d) => accountId(v, d, home)),
      ].map((a) => ({ vendor: a.vendor, configDir: a.configDir, id: a.id }));
      const local = await readLocalUsage(accounts, since, now);
      progress = local.progress;
      /* 这几家本机会话记录里已经含 Neox 派的那些, 账本里的同家记录去掉免得重算; 反重力本机没读到 (没装 / 读不了库) 时留着账本 */
      const localVendors = new Set<string>(['codex', 'claude']);
      if (local.records.some((r) => r.vendor === 'antigravity')) localVendors.add('antigravity');
      records = [...records.filter((r) => !r.vendor || !localVendors.has(r.vendor)), ...local.records];
      /* M-01 其余几家 (OpenCode / Pi / Kimi / WorkBuddy / DSH / ZCode) 读它们自己的记录; 读到了的那家, 账本里的去掉免得重算 */
      try {
        const { scanOtherAgents } = await import('../../../director/agentLocalUsage.js');
        const other = await scanOtherAgents(since, now);
        const got = new Set(other.map((r) => r.agentId));
        records = [...records.filter((r) => !(r.meta?.kind !== 'local' && got.has(r.agentId))), ...other];
      } catch { /* 读不了就只有账本 */ }
    }
    try {
      const { getDatabase } = await import('@mevrel/platform/platform/database.js');
      const { neoxRecords } = await import('../../../director/neoxUsage.js');
      const db = getDatabase();
      const turns = db.getTurnMetrics({ sinceMs: since, limit: 5000 });
      const tools = db.getToolMetrics({ sinceMs: since, limit: 20000 });
      records.push(...neoxRecords(turns, tools, { toolsComplete: tools.length < 20000 }));
    } catch { /* 库没开 / 老库没这张表 */ }
    /* 自定义范围结束在过去时, 账本 / 本库没按 until 截的再截一遍 */
    return { records: records.filter((r) => r.at >= since && r.at <= now), progress };
  };
  const usageSource = (v: unknown): 'local' | 'neox' => (v === 'neox' ? 'neox' : 'local');
  ipcMain.handle('director:usage', async (_e, opts?: { days?: unknown; end?: unknown; filter?: unknown; source?: unknown; page?: unknown; pageSize?: unknown; breakdown?: unknown; sort?: unknown }) => {
    const days = usageDays(opts?.days);
    const { summarizeByAccount, recentRuns, filterUsage, usageFacets, parseUsageFilter, agentBreakdown } = await import('../../../director/usageSummary.js');
    const now = usageNow(opts?.end);
    const { records: all, progress } = await usageRecords(days, now, usageSource(opts?.source));
    /* 整页筛选: 汇总 / 明细都用筛过的; 选项用没筛过的 */
    const records = filterUsage(all, parseUsageFilter(opts?.filter));
    const pageSize = typeof opts?.pageSize === 'number' && opts.pageSize > 0 && opts.pageSize <= 200 ? Math.floor(opts.pageSize) : 8;
    const page = typeof opts?.page === 'number' && opts.page >= 0 ? Math.floor(opts.page) : 0;
    /* sort = 'tokens': 当天 / 模型 / 工作区页的「token 排行」—— 用得多的在前 */
    const { runTokens } = await import('../../../director/usageSummary.js');
    const sortedAll = [...records].sort(opts?.sort === 'tokens' ? (a, b) => runTokens(b) - runTokens(a) : (a, b) => b.at - a.at);
    const runs = recentRuns(sortedAll.slice(page * pageSize, page * pageSize + pageSize), pageSize);
    return {
      days, accounts: summarizeByAccount(records, { now, days }), runs, runsTotal: records.length, page, pageSize,
      facets: usageFacets(all), progress,
      ...(opts?.breakdown === true ? { breakdown: agentBreakdown(records, { now, days }) } : {}),
    };
  });
  /* F-06 导出整个筛选范围 (不止页面上那 50 次), 主进程弹保存框 */
  ipcMain.handle('director:usageExport', async (e, req?: { days?: unknown; end?: unknown; format?: unknown; zh?: unknown; filter?: unknown }) => {
    try {
      const days = usageDays(req?.days);
      const json = req?.format === 'json';
      const now = usageNow(req?.end);
      const { recentRuns, filterUsage, parseUsageFilter } = await import('../../../director/usageSummary.js');
      const { usageCsv, usageJson } = await import('../../../director/usageExport.js');
      const runs = recentRuns(filterUsage((await usageRecords(days, now, usageSource((req as { source?: unknown } | undefined)?.source))).records, parseUsageFilter(req?.filter)), Infinity);
      const { dialog, BrowserWindow } = await import('electron');
      const d = new Date(now);
      const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      const opts = {
        title: req?.zh === false ? 'Export usage' : '导出用量',
        defaultPath: `neox-usage-${days}d-${stamp}.${json ? 'json' : 'csv'}`,
        filters: [json ? { name: 'JSON', extensions: ['json'] } : { name: 'CSV', extensions: ['csv'] }],
      };
      const win = BrowserWindow.fromWebContents(e.sender);
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
      if (r.canceled || !r.filePath) return { ok: false, canceled: true };
      const { writeFile } = await import('node:fs/promises');
      await writeFile(r.filePath, json ? usageJson(runs, { days, exportedAt: now }) : usageCsv(runs), 'utf8');
      return { ok: true, path: r.filePath, count: runs.length };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  });

  /* 一键装: 进度逐行推 director:install-progress; 同一家同时只装一次 */
  const installing = new Map<string, AbortController>();
  ipcMain.handle('director:install', async (e, vendor: unknown) => {
    const { DIRECTOR_VENDORS } = await import('../../../director/vendors.js');
    if (typeof vendor !== 'string' || !(DIRECTOR_VENDORS as readonly string[]).includes(vendor)) return { ok: false, error: 'bad request' };
    if (installing.has(vendor)) return { ok: false, error: '正在装' };
    const { runInstall } = await import('../../../director/quickAccess.js');
    const ac = new AbortController();
    installing.set(vendor, ac);
    try {
      const r = await runInstall(vendor as never, {
        signal: ac.signal,
        onProgress: (p) => { if (!e.sender.isDestroyed()) e.sender.send('director:install-progress', { vendor, ...p }); },
      });
      const { __resetDetectCache } = await import('../../../plugins/externalAgent/runner.js');
      __resetDetectCache();
      ovCache = null; /* 装上了: 下次要现探 */
      return r;
    } finally {
      installing.delete(vendor);
    }
  });
  ipcMain.handle('director:install-cancel', (_e, vendor: unknown) => {
    if (typeof vendor === 'string') installing.get(vendor)?.abort();
    return { ok: true };
  });

  /* 一键登: 过常用网络闸 → (launch=true 时) 开系统终端跑登录命令 → 盯本机登录文件, 登好推 director:login-done。
   * Agent Hub 自己在 Neox 的终端里跑登录命令, 只用 launch=false 的「闸 + 盯」。
   * target: Director 账号 id, 或 Hub 的 agent id (= 那家的默认账号) */
  const watching = new Map<string, () => void>();
  ipcMain.handle('director:login', async (e, target: unknown, opts?: { launch?: boolean }) => {
    if (typeof target !== 'string') return { ok: false, error: 'bad request' };
    const { DIRECTOR_VENDORS, listAccounts, vendorOfAgentId } = await import('../../../director/vendors.js');
    const hubVendor = vendorOfAgentId(target);
    const account = hubVendor
      ? listAccounts(hubVendor).find((a) => a.preferred) ?? listAccounts(hubVendor)[0]
      : DIRECTOR_VENDORS.flatMap((v) => listAccounts(v)).find((a) => a.id === target);
    if (!account) return { ok: false, error: '没找到这个账号' };
    const q = await import('../../../director/quickAccess.js');
    let r: { ok: boolean; error?: string; gate?: boolean; command?: string };
    if (opts?.launch === false) {
      const { checkNetworkGate } = await import('../../../director/networkGate.js');
      const v = await checkNetworkGate('login').catch(() => null);
      r = v?.verdict === 'ask' ? { ok: false, gate: true, error: v.message } : { ok: true };
    } else {
      r = await q.launchLogin(account);
    }
    if (!r.ok) return r;
    watching.get(target)?.();
    watching.set(target, q.watchLogin(account, (done) => {
      watching.delete(target);
      ovCache = null; /* 登好了: 下次要现探 */
      if (!e.sender.isDestroyed()) e.sender.send('director:login-done', { target, accountId: account.id, ...done });
    }));
    return r;
  });
  ipcMain.handle('director:login-cancel', (_e, accountId: unknown) => {
    if (typeof accountId === 'string') watching.get(accountId)?.();
    return { ok: true };
  });

  /* C-05 第一次在这个仓库点「开始」: 把这套分工记成仓库默认 (已经记过就不动) */
  ipcMain.handle('director:rememberLineup', async (_e, req: unknown) => {
    const r = (req && typeof req === 'object' ? req : {}) as { repo?: unknown; roles?: unknown };
    if (typeof r.repo !== 'string' || !r.roles || typeof r.roles !== 'object') return { ok: false, remembered: false };
    const { rememberConfirmedLineup } = await import('../../../director/lineupTool.js');
    return { ok: true, remembered: rememberConfirmedLineup(r.repo, r.roles as Record<string, string>) };
  });

  /* E-05 外部成员这一步改了哪些文件 + 逐个退回 (只认 Neox 的隔离副本, 见 stepChanges.locate) */
  ipcMain.handle('director:stepChanges', async (_e, req: unknown) => {
    const r = (req && typeof req === 'object' ? req : {}) as { worktree?: unknown; revert?: unknown };
    if (typeof r.worktree !== 'string') return { ok: false, error: '找不到这一步的工作副本' };
    const { listStepChanges, revertStepFile } = await import('../../../director/stepChanges.js');
    return typeof r.revert === 'string' ? revertStepFile(r.worktree, r.revert) : listStepChanges(r.worktree);
  });

  /* H-06 Neox 代改过哪些设置 (最近 10 次) + 一键还原某一次 */
  ipcMain.handle('director:settingsHistory', async (_e, req: unknown) => {
    const r = (req && typeof req === 'object' ? req : {}) as { agent?: unknown; restore?: unknown };
    const { vendorOfAgentId } = await import('../../../director/vendors.js');
    const vendor = typeof r.agent === 'string' ? vendorOfAgentId(r.agent) : undefined;
    if (!vendor) return { ok: false, items: [] };
    const sp = await import('../../../director/settingsProxy.js');
    let message: string | undefined;
    let ok = true;
    if (typeof r.restore === 'string') {
      const res = sp.restoreAgentSettings(vendor, r.restore);
      ok = res.ok;
      message = res.ok ? res.message : res.error;
    }
    const items = sp.listSettingsBackups(vendor).slice(0, 10).map((b) => ({ id: b.id, at: b.at, restoreOf: b.restoreOf ?? null, changes: b.changes.map((c) => ({ setting: c.setting, from: c.from, to: c.to })) }));
    return { ok, message, items };
  });

  /* V-03 自定义命令行 Agent: 列 / 加 / 删; 改了立刻重登, 对话里马上能派 */
  ipcMain.handle('agentHub:custom', async (_e, req: unknown) => {
    const r = (req && typeof req === 'object' ? req : {}) as { action?: unknown; id?: unknown; agent?: unknown };
    const c = await import('../../../agentHub/customAgents.js');
    let result: { ok: boolean; errors?: string[] } = { ok: true };
    if (r.action === 'add' && r.agent && typeof r.agent === 'object') {
      const a = r.agent as { name?: unknown; command?: unknown; args?: unknown; format?: unknown };
      const res = c.upsertCustomAgent({ name: String(a.name ?? ''), command: String(a.command ?? ''), args: String(a.args ?? ''), format: String(a.format ?? 'text') as never });
      result = res.ok ? { ok: true } : { ok: false, errors: res.errors };
    } else if (r.action === 'remove' && typeof r.id === 'string') {
      c.removeCustomAgent(r.id);
    }
    if (r.action === 'add' || r.action === 'remove') {
      const { registerCustomAgents } = await import('../../../agentHub/register.js');
      try { registerCustomAgents(); } catch (err: any) { result = { ok: false, errors: [err?.message ?? String(err)] }; }
      const { __resetDetectCache } = await import('../../../plugins/externalAgent/runner.js');
      __resetDetectCache();
    }
    return { ...result, agents: c.loadCustomAgents() };
  });

  /* G-06 多账号: 列 / 加一个 (开新目录 + 拉起它的登录) / 删登记。target 是 Hub 的 agent id */
  ipcMain.handle('director:accounts', async (_e, req: unknown) => {
    const r = (req && typeof req === 'object' ? req : {}) as { agent?: unknown; action?: unknown; id?: unknown; planId?: unknown };
    const v = await import('../../../director/vendors.js');
    const vendor = typeof r.agent === 'string' ? v.vendorOfAgentId(r.agent) : undefined;
    if (!vendor) return { ok: false, error: 'bad request', accounts: [] };
    const multi = !!v.CONFIG_DIR_ENV[vendor];
    if (!multi && (r.action === 'add' || r.action === 'remove')) return { ok: false, error: '这一家不支持多账号', accounts: [] };
    let launched: { ok: boolean; error?: string; gate?: boolean } | null = null;
    /* B-09 档位认不出: 用户手选一次, 存成这个账号的 planOverride (空 = 清掉) */
    if (r.action === 'plan' && typeof r.id === 'string') {
      const acc = v.listAccounts(vendor).find((a) => a.id === r.id);
      const stored = v.loadStoredAccounts().find((s) => s.vendor === vendor && v.accountId(vendor, s.configDir) === r.id);
      if (acc) v.upsertStoredAccount({ ...(stored ?? {}), vendor, configDir: acc.configDir, ...(typeof r.planId === 'string' && r.planId ? { planOverride: r.planId } : { planOverride: undefined }) });
    }
    let added: string | null = null;
    if (r.action === 'add') {
      const dir = v.nextAccountDir(vendor);
      if (!dir) return { ok: false, error: '开不出新的账号目录', accounts: [] };
      /* 12-16 目录当场建好: 只登记不建, `codex login` 见 CODEX_HOME 不存在直接退出; 下一次「添加」也会撞上同一个编号 */
      try { v.ensureAccountDir(dir); } catch (err: any) { return { ok: false, error: `建不了账号目录: ${err?.message ?? err}`, accounts: [] }; }
      v.upsertStoredAccount({ vendor, configDir: dir });
      added = dir;
      const account = v.listAccounts(vendor).find((a) => a.configDir === dir);
      /* D-01 Hub 自己在控制台里拉登录 (noLaunch) 时不开系统终端, 只过常用网络闸 */
      if (account && (r as { noLaunch?: unknown }).noLaunch === true) {
        const { checkNetworkGate } = await import('../../../director/networkGate.js');
        const g = await checkNetworkGate('login').catch(() => null);
        if (g?.verdict === 'ask') launched = { ok: false, gate: true, error: g.message };
      } else if (account) {
        const { launchLogin } = await import('../../../director/quickAccess.js');
        launched = await launchLogin(account);
      }
    } else if (r.action === 'remove' && typeof r.id === 'string') {
      v.removeStoredAccount(vendor, r.id);
    } else if (r.action === 'import') {
      /* D-02 导入已有目录: 校验真是这家的配置目录再登记 (不动里面任何东西) */
      const fsm = await import('node:fs');
      const pth = await import('node:path');
      const dir = typeof (r as { configDir?: unknown }).configDir === 'string' ? pth.resolve(String((r as { configDir?: unknown }).configDir)) : '';
      const marks = vendor === 'codex' ? ['config.toml', 'auth.json', 'sessions'] : vendor === 'claude' ? ['.claude.json', 'settings.json', 'projects', '.credentials.json'] : [];
      if (!dir || !marks.some((m) => fsm.existsSync(pth.join(dir, m)))) {
        return { ok: false, error: vendor === 'codex' ? '这个文件夹不像 Codex 的配置目录 (没有 config.toml / auth.json / sessions)' : '这个文件夹不像 Claude Code 的配置目录 (没有 .claude.json / settings.json / projects)', accounts: v.listAccounts(vendor).map((a) => ({ id: a.id, configDir: a.configDir, isDefault: a.isDefault, preferred: !!a.preferred, loggedIn: 'unknown', authKind: 'unknown', plan: null })) };
      }
      v.upsertStoredAccount({ vendor, configDir: dir });
    } else if (r.action === 'label' && typeof r.id === 'string') {
      /* D-03 起个别名 (空 = 清掉); 发现来的目录第一次改名时顺带登记 */
      const acc = v.listAccounts(vendor).find((a) => a.id === r.id);
      const label = typeof (r as { label?: unknown }).label === 'string' ? String((r as { label?: unknown }).label).trim().slice(0, 40) : '';
      const stored = v.loadStoredAccounts().find((s) => s.vendor === vendor && v.accountId(vendor, s.configDir) === r.id);
      if (acc) v.upsertStoredAccount({ ...(stored ?? {}), vendor, configDir: acc.configDir, label: label || undefined });
    } else if (r.action === 'prefer' && typeof r.id === 'string') {
      /* 设成 Neox 默认用的账号 (启动控制台 / 没钉账号的仓库派活都用它) */
      if (!v.setPreferredAccount(vendor, r.id)) return { ok: false, error: '没找到这个账号', accounts: [] };
    } else if (r.action === 'dispatch' && (typeof r.id === 'string' || r.id === null)) {
      /* G-03 派活专用账号 (null = 跟默认账号走) */
      if (!v.setDispatchAccount(vendor, r.id as string | null)) return { ok: false, error: '没找到这个账号', accounts: [] };
    } else if (r.action === 'net' && typeof r.id === 'string' && multi) {
      /* 12-16 账号单独的出口: '' = 跟 Agent; direct; custom + 地址 (地址只进 0600 的账号表, 不回界面) */
      const q = r as { proxyMode?: unknown; proxyUrl?: unknown };
      const mode = q.proxyMode === 'direct' || q.proxyMode === 'custom' ? q.proxyMode : undefined;
      const url = typeof q.proxyUrl === 'string' ? q.proxyUrl.trim() : '';
      const { isProxyUrl } = await import('../../../agentHub/settings.js');
      if (mode === 'custom' && !isProxyUrl(url)) return { ok: false, error: '代理地址格式不对', accounts: [] };
      if (!v.patchStoredAccount(vendor, r.id, { proxyMode: mode, proxyUrl: mode === 'custom' ? url : undefined })) return { ok: false, error: '没找到这个账号', accounts: [] };
    } else if (r.action === 'browser' && typeof r.id === 'string') {
      /* 12-16 这个账号网页授权用哪个浏览器 (只认列表里有的 id) */
      const b = (r as { browser?: unknown }).browser;
      const { listLoginBrowsers } = await import('../../../director/loginBrowser.js');
      if (typeof b !== 'string' || !listLoginBrowsers().some((o) => o.id === b)) return { ok: false, error: '没有这个浏览器', accounts: [] };
      if (!v.patchStoredAccount(vendor, r.id, { loginBrowser: b })) return { ok: false, error: '没找到这个账号', accounts: [] };
    }
    const { detectLogin } = await import('../../../director/login.js');
    const { getDirectorBrain } = await import('../../../director/brainSlot.js');
    const { accountEmail, accountAuthTrouble } = await import('../../../agentHub/agentProfile.js');
    const fs = await import('node:fs');
    const path = await import('node:path');
    const brain = getDirectorBrain();
    const accounts = v.listAccounts(vendor).map((a) => {
      const l = detectLogin(a);
      const known = brain ? brain.resolvePlan(l) : null;
      /* 邮箱 (Claude: .claude.json 的 oauthAccount; Codex: id_token 负载; agy: 它的日志) —— 只给本机界面看 */
      const email = accountEmail(String(r.agent), a.configDir);
      /* D-05 Codex: 配置走第三方渠道, 但 auth.json 里 ChatGPT 也登着 (切回「订阅」就能用) —— 只看有没有 tokens 这一项, 不读值 */
      let alsoSubscription = false;
      if (vendor === 'codex' && l.authKind === 'apiKey') {
        try { alsoSubscription = !!JSON.parse(fs.readFileSync(path.join(a.configDir, 'auth.json'), 'utf8'))?.tokens; } catch { /* 没登过 */ }
      }
      return {
        id: a.id, configDir: a.configDir, isDefault: a.isDefault, preferred: !!a.preferred, dispatch: !!a.dispatch, label: a.label, loggedIn: email && l.loggedIn === 'unknown' ? 'yes' : l.loggedIn, authKind: l.authKind,
        /* 显示名: 套餐表里认得出就用表里的名字, 认不出用原始串 */
        plan: known?.label ?? l.plan ?? null,
        planTier: l.planTier ?? null,
        billing: l.org?.billing ?? null,
        provider: l.provider ?? null,
        email,
        alsoSubscription,
        /* D-10 最近一个会话里鉴权失败了 (CLI 自己报的原文), 卡上标红 + 一键重新登录 */
        authTrouble: (() => { try { return accountAuthTrouble(String(r.agent), a.configDir); } catch { return null; } })(),
        planSource: l.planSource,
        planKnown: !!known,
        /* 12-16 账号自己的出口 (地址里的账号密码遮掉) + 授权浏览器 */
        proxyMode: a.proxyMode ?? null,
        proxyShown: a.proxyUrl ? a.proxyUrl.replace(/\/\/[^/@]+@/, '//***@') : null,
        loginBrowser: a.loginBrowser ?? null,
      };
    });
    return {
      ok: launched ? launched.ok : true, ...(launched && !launched.ok ? { error: launched.error, gate: launched.gate } : {}),
      accounts, multi, planOptions: brain?.plansFor?.(vendor) ?? [], ...(added ? { added } : {}),
    };
  });

  /* D-03 常用网络: 看 / 记住当前 / 删 / 开关 (默认只读本地记录，仅在显式 trust/probe 时检测网络) */
  ipcMain.handle('director:networks', async (_e, req: unknown) => {
    const g = await import('../../../director/networkGate.js');
    const r = (req && typeof req === 'object' ? req : {}) as { action?: string; id?: unknown; enabled?: unknown; name?: unknown; countries?: unknown; probe?: unknown };
    if (r.action === 'trust') await g.trustCurrentNetwork();
    else if (r.action === 'remove' && typeof r.id === 'string') g.removeTrustedNetwork(r.id);
    else if (r.action === 'enable' && typeof r.enabled === 'boolean') g.setNetworkGateEnabled(r.enabled);
    else if (r.action === 'rename' && typeof r.id === 'string' && typeof r.name === 'string') g.renameTrustedNetwork(r.id, r.name);
    /* L-06 禁止出口地区 (整张名单替换) */
    else if (r.action === 'deny' && Array.isArray(r.countries)) g.setDenyCountries(r.countries);
    const current = (r.action === 'trust' || r.probe === true)
      ? await g.checkNetworkGate('account').catch(() => null)
      : null;
    /* F-06 开源版不出网查出口 IP, 只按本机网络 (Wi-Fi / 网关) 认 —— 界面文案跟着说 */
    const { DISTRIBUTION } = await import('@mevrel/kernel/platform/distribution.js');
    return {
      ...g.listTrustedNetworks(), currentTrusted: current ? current.verdict === 'allow' : null, egressAware: DISTRIBUTION.officialServices,
      /* L-05 最近的拦截 (网络页顶上状态卡) */
      recentBlocks: g.recentGateBlocks(5),
    };
  });

  ipcMain.handle('agentHub:set', async (_e, id: unknown, patch: unknown) => {
    const { hubAgent } = await import('../../../agentHub/catalog.js');
    if (typeof id !== 'string' || !hubAgent(id) || !patch || typeof patch !== 'object') {
      return { ok: false, error: 'bad request' };
    }
    const { saveHubAgentSettings } = await import('../../../agentHub/settings.js');
    try {
      /* 密钥只进本机文件, 不回给界面: 只告诉它存没存 */
      const { publicSettings } = await import('../../../agentHub/settings.js');
      const { apiKeySet, quotaKeySet, ...settings } = publicSettings(saveHubAgentSettings(id, patch as Record<string, never>));
      /* G-01 调用上限改大 / 取消了: 排着的派活能进几个进几个 */
      if ('maxSessions' in (patch as object)) (await import('../../../agentHub/runSlots.js')).recheckSlots();
      return { ok: true, settings, apiKeySet, quotaKeySet };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  });

  /* Agent 档案 (11-26 详情页): 身份 / 配置 / 清单 / 会话 / 在跑的进程; 只读 */
  ipcMain.handle('agentHub:profile', async (_e, agent: unknown, configDir?: unknown) => {
    if (typeof agent !== 'string') return null;
    const { agentProfile } = await import('../../../agentHub/agentProfile.js');
    try { return agentProfile(agent, typeof configDir === 'string' && configDir ? configDir : undefined); } catch (err: any) { return { error: err?.message ?? String(err) }; }
  });
  /* 11-27 只有本机一份的几家: 默认纯本地只读，不主动携带用户凭证联网探测；仅显式 opts.live===true 才按需联网 */
  ipcMain.handle('agentHub:authModes', async (_e, agent: unknown, opts?: { live?: boolean }) => {
    if (typeof agent !== 'string') return [];
    const { authModes } = await import('../../../agentHub/authModes.js');
    try {
      const modes = authModes(agent);
      if (opts?.live !== true) return modes;
      const { hubAgentSettings } = await import('../../../agentHub/settings.js');
      /* Pi: Hub 里配了渠道就用通用中转余额; 否则问 Pi 默认服务商 */
      if (agent === 'pi' && !modes.some((m) => m.id === 'account')) {
        const pset = hubAgentSettings('pi');
        if (pset.apiBaseUrl && pset.apiKey) {
          const { fetchRelayQuota } = await import('../../../agentHub/relayQuota.js');
          const rq = await capped(fetchRelayQuota(pset.apiBaseUrl, pset.apiKey), 15_000, null);
          if (rq?.balance) modes.unshift({ id: 'account', kind: 'account', label: 'Pi 渠道账户', detail: rq.balance.currency, loggedIn: true, dispatch: false, where: 'cli', meters: [], at: rq.at });
        } else {
          const { fetchPiQuota } = await import('../../../agentHub/providerQuota.js');
          const b = await capped(fetchPiQuota(), 15_000, { ok: false, error: '查询超时', at: Date.now() } as const);
          if (b.ok) modes.unshift({ id: 'account', kind: 'account', label: `${b.provider ?? 'Pi'} 账户`, detail: '渠道余额', loggedIn: true, dispatch: false, where: 'cli', meters: [], at: b.at });
        }
      }
      /* OpenCode: Go 订阅的 5 小时 / 周 / 月窗口 (API Key 或 Console Cookie) */
      if (agent === 'opencode' && !modes.some((m) => m.id === 'account')) {
        const { fetchOpenCodeQuota } = await import('../../../agentHub/opencodeQuota.js');
        const oc = await capped(fetchOpenCodeQuota({ cookie: hubAgentSettings('opencode').quotaKey }), 15_000, null);
        if (oc?.windows.length) modes.unshift({
          id: 'account', kind: 'account', label: oc.plan ?? 'OpenCode Go', detail: 'Go 订阅', loggedIn: true, dispatch: false, where: 'cli',
          meters: oc.windows.map((w) => ({ name: w.label, used: w.usedPercent, total: 100, unit: 'token', ...(w.resetsAt ? { resetAt: w.resetsAt } : {}) })), at: oc.at,
        });
      }
      /* ZCode: ① 设置里的 GLM Coding Plan Key 直连 ② 本机 JWT 账单 (查不到才是日志里那一份) */
      if (agent === 'zcode' && modes[0]) {
        const zset = hubAgentSettings('zcode');
        if (zset.quotaKey?.trim()) {
          const { fetchGlmQuota } = await import('../../../agentHub/glmQuota.js');
          const g = await capped(fetchGlmQuota(zset.quotaKey, { region: zset.quotaRegion ?? 'global' }), 15_000, null);
          if (g?.windows.length) {
            modes[0].meters = g.windows.map((w) => ({ name: w.label, used: w.usedPercent, total: 100, unit: 'token', ...(w.resetsAt ? { resetAt: w.resetsAt } : {}) }));
            if (g.plan) modes[0].plan = g.plan;
            if (g.planEndsAt) modes[0].planEndsAt = g.planEndsAt;
            modes[0].at = g.at;
          }
        } else {
          const { fetchZcodeQuota } = await import('../../../agentHub/providerQuota.js');
          const live = await capped(fetchZcodeQuota(), 8_000, { ok: false, error: '查询超时', at: Date.now() } as const);
          if (live.ok) {
            modes[0].meters = live.meters;
            if (live.plan) modes[0].plan = live.plan;
            if (live.planEndsAt) modes[0].planEndsAt = live.planEndsAt;
            modes[0].at = live.at;
          }
        }
      }
      return modes;
    } catch { return []; }
  });
  /* 11-27 Key 卡上的余额: 严格被动模式 —— 仅当用户显式手动点击刷新 (force===true) 时才查，绝不在页面挂载或切窗时主动联网 */
  ipcMain.handle('agentHub:balances', async (_e, agent: unknown, force?: unknown) => {
    if (typeof agent !== 'string' || force !== true) return {};
    const { peekEgressDenied } = await import('../../../agentHub/egressWatch.js');
    const denied = peekEgressDenied(agent, { passive: true });
    const { modeSecrets } = await import('../../../agentHub/authModes.js');
    const { cachedBalance } = await import('../../../agentHub/apiBalance.js');
    const out: Record<string, unknown> = {};
    for (const s of modeSecrets(agent)) {
      out[s.modeId] = denied ? { ok: false, error: '出口在禁止地区, 不查', at: Date.now() } : await capped(cachedBalance(`${agent}:${s.modeId}`, s.baseUrl, s.key, force === true), 15_000, timeoutBalance());
    }
    /* O-08 Kimi 官方账号的订阅额度 (5 小时 / 7 天 / 本月 + 加油包) */
    if (agent === 'kimi_code') {
      const { kimiLoggedIn, fetchKimiQuota } = await import('../../../agentHub/kimiQuota.js');
      if (kimiLoggedIn()) {
        const hit = kimiQuotaCache && force !== true && Date.now() - kimiQuotaCache.at < 2 * 60_000 ? kimiQuotaCache : null;
        out.account = denied ? { ok: false, error: '出口在禁止地区, 不查', at: Date.now() } : hit ?? (kimiQuotaCache = await capped(fetchKimiQuota(), 15_000, timeoutBalance()));
      }
    }
    /* Pi: Hub 里配的渠道余额, 否则 Pi 默认服务商 (new-api) 的余额 / 累计已用 */
    if (agent === 'pi') {
      const { hubAgentSettings } = await import('../../../agentHub/settings.js');
      const pset = hubAgentSettings('pi');
      if (pset.apiBaseUrl && pset.apiKey) {
        const { fetchRelayQuota } = await import('../../../agentHub/relayQuota.js');
        const rq = await capped(fetchRelayQuota(pset.apiBaseUrl, pset.apiKey), 15_000, null);
        out.account = rq?.balance
          ? { ok: true, kind: 'balance', currency: rq.balance.currency, available: rq.balance.available, ...(rq.balance.used != null ? { used: rq.balance.used } : {}), ...(rq.balance.granted != null ? { granted: rq.balance.granted } : {}), at: rq.at }
          : { ok: false, error: rq?.error?.message ?? '渠道没给余额', at: Date.now() };
      } else {
        const { fetchPiQuota } = await import('../../../agentHub/providerQuota.js');
        const b = await capped(fetchPiQuota(), 15_000, { ok: false, error: '查询超时', at: Date.now() } as const);
        out.account = b.ok ? { ok: true, kind: 'balance', currency: b.currency, available: b.available, ...(b.used != null ? { used: b.used } : {}), ...(b.granted != null ? { granted: b.granted } : {}), at: b.at } : b;
      }
    }
    /* OpenCode: Go 订阅窗口 (Key / Cookie); 订阅失效把服务端的提示带回来 */
    if (agent === 'opencode') {
      const { hubAgentSettings } = await import('../../../agentHub/settings.js');
      const { fetchOpenCodeQuota } = await import('../../../agentHub/opencodeQuota.js');
      const oc = await capped(fetchOpenCodeQuota({ cookie: hubAgentSettings('opencode').quotaKey }), 15_000, null);
      out.account = oc?.windows.length
        ? { ok: true, kind: 'windows', windows: oc.windows.map((w) => ({ id: w.id, label: w.label, usedPercent: Math.round(w.usedPercent), resetsAt: w.resetsAt ?? null })), at: oc.at }
        : { ok: false, error: oc?.error?.message ?? '没有额度数据', at: oc?.at ?? Date.now() };
    }
    /* 11-27 WorkBuddy 账户积分: 走客户端自己的本机 IPC (ticket 握手), 宿主注入会话, token 不经过我们 */
    if (agent === 'workbuddy') {
      const { workbuddyInfo } = await import('../../../agentHub/accountInfo.js');
      if (workbuddyInfo().loggedIn) {
        const { fetchWorkbuddyCredits } = await import('../../../agentHub/workbuddyCredits.js');
        const c = await capped(fetchWorkbuddyCredits(force === true), 10_000, timeoutBalance());
        out.account = c.ok
          ? { ok: true, kind: 'credits', remaining: c.remaining, total: c.total, used: c.used, groups: c.groups, plan: c.plan, isPaid: c.isPaid, at: c.at }
          : c;
      }
    }
    /* O-05 DSH 客户端登的 DeepSeek 官方账号: 照 DSH 自己的接口查余额 (token 只在主进程内存里用一次) */
    if (agent === 'deepseek_harness') {
      const fs = await import('node:fs');
      const path = await import('node:path');
      const os = await import('node:os');
      const { fetchDshAccountBalance } = await import('../../../agentHub/apiBalance.js');
      let yaml = '';
      try { yaml = fs.readFileSync(path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), '.credentials.yaml'), 'utf8'); } catch { /* 没登 */ }
      if (yaml) {
        const hit = dshAccountCache && force !== true && Date.now() - dshAccountCache.at < 5 * 60_000 ? dshAccountCache : null;
        out.account = denied ? { ok: false, error: '出口在禁止地区, 不查', at: Date.now() } : hit ?? (dshAccountCache = await capped(fetchDshAccountBalance(yaml), 15_000, timeoutBalance()));
      }
    }
    return out;
  });
  /* N-02 合规体检: 只读本机文件 / 进程表; fix 只认 finding id, 路径由主进程自己算 */
  ipcMain.handle('agentHub:compliance', async (_e, agent: unknown, fixId?: unknown) => {
    if (typeof agent !== 'string') return [];
    const { complianceFindings, fixCompliance } = await import('../../../agentHub/compliance.js');
    try {
      if (typeof fixId === 'string' && complianceFindings(agent).some((f) => f.id === fixId && f.fixable)) fixCompliance(fixId);
      return complianceFindings(agent);
    } catch { return []; }
  });
  /* L-09 DSH 配置一览 (只读 ~/.dsh, 不启动 dsh) */
  ipcMain.handle('agentHub:dshInfo', async () => {
    const { dshInfo } = await import('../../../agentHub/dshInfo.js');
    try { return dshInfo(); } catch { return null; }
  });
  /* Claude Code 认识的具体模型 (只读它的可执行文件, 一个版本扫一次) */
  ipcMain.handle('agentHub:claudeModels', async () => {
    const { claudeModels } = await import('../../../agentHub/claudeModels.js');
    return claudeModels();
  });
  /* I-01 会话页: 这个账号的会话 (最多 400 个, 带缓存); 目录只认登记过的账号, 不收任意路径 */
  ipcMain.handle('agentHub:sessions', async (_e, agent: unknown, configDir: unknown) => {
    /* 11-27 WorkBuddy / ZCode / DSH / Kimi: 只有本机一份, 不分账号 */
    if (agent === 'workbuddy' || agent === 'zcode' || agent === 'deepseek_harness' || agent === 'kimi_code' || agent === 'opencode' || agent === 'pi') {
      const { listAgentSessions } = await import('../../../agentHub/agentProfile.js');
      return listAgentSessions(agent, '');
    }
    if (agent !== 'codex' && agent !== 'claude_code' && agent !== 'antigravity') return [];
    const path = await import('node:path');
    const v = await import('../../../director/vendors.js');
    const vendor = agent === 'codex' ? 'codex' : agent === 'claude_code' ? 'claude' : 'antigravity';
    const os = await import('node:os');
    const want = typeof configDir === 'string' && configDir ? path.resolve(configDir.replace(/^~(?=$|\/)/, os.homedir())) : null;
    const acc = want ? v.listAccounts(vendor).find((a) => path.resolve(a.configDir) === want) : v.preferredAccount(vendor);
    if (!acc) return [];
    const { listAgentSessions } = await import('../../../agentHub/agentProfile.js');
    return listAgentSessions(agent, acc.configDir);
  });
  /* E-03 Codex 的 MCP: 开关 (表里的 enabled) / 删整张表 (连 env 子表; 删掉的原文留底到 ~/.neox/director/table-backups, 0600) */
  ipcMain.handle('agentHub:codexMcp', async (_e, req: unknown) => {
    const r = (req && typeof req === 'object' ? req : {}) as { configDir?: unknown; name?: unknown; action?: unknown; enabled?: unknown; kind?: unknown; fields?: unknown };
    if (typeof r.configDir !== 'string' || typeof r.name !== 'string' || !/^[\w-]{1,64}$/.test(r.name)) return { ok: false, error: '名字只能用字母、数字、- 和 _' };
    /* E-01 / E-03 新增或编辑: 渠道 [model_providers.x] / MCP [mcp_servers.x], 只写白名单里的几个键 */
    if (r.action === 'upsert') {
      const kind = r.kind === 'provider' ? 'provider' : r.kind === 'mcp' ? 'mcp' : null;
      const f = (r.fields && typeof r.fields === 'object' ? r.fields : {}) as Record<string, unknown>;
      if (!kind) return { ok: false, error: 'bad request' };
      const fs = await import('node:fs');
      const path = await import('node:path');
      const os = await import('node:os');
      const { setTableKey } = await import('../../../director/tomlTables.js');
      const file = path.join(r.configDir.replace(/^~(?=$|\/)/, os.homedir()), 'config.toml');
      let text = '';
      try { text = fs.readFileSync(file, 'utf8'); } catch { /* 新文件 */ }
      const table = `${kind === 'provider' ? 'model_providers' : 'mcp_servers'}.${r.name}`;
      const str = (k: string) => (typeof f[k] === 'string' ? String(f[k]).trim() : '');
      const writes: Array<[string, string | null, 'raw' | undefined]> = [];
      if (kind === 'provider') {
        const url = str('base_url');
        if (!/^https?:\/\/\S{3,200}$/.test(url)) return { ok: false, error: '接口地址要以 http:// 或 https:// 开头' };
        const envKey = str('env_key');
        if (envKey && !/^[A-Z][A-Z0-9_]{1,63}$/.test(envKey)) return { ok: false, error: '密钥变量名要全大写 (如 A6_API_KEY), 这里只填变量名, 不填密钥本身' };
        const wire = str('wire_api');
        if (wire && wire !== 'chat' && wire !== 'responses') return { ok: false, error: 'wire_api 只能是 chat 或 responses' };
        writes.push(['name', str('display') || r.name, undefined], ['base_url', url, undefined], ['env_key', envKey || null, undefined], ['wire_api', wire || null, undefined]);
      } else {
        const command = str('command');
        const url = str('url');
        if (!command && !/^https?:\/\/\S{3,200}$/.test(url)) return { ok: false, error: '填命令 (本地 MCP) 或 http(s) 地址 (远程 MCP), 二选一' };
        const args = Array.isArray(f.args) ? (f.args as unknown[]).map(String).filter(Boolean).slice(0, 30) : [];
        writes.push(['command', command || null, undefined], ['args', command && args.length ? `[${args.map((a) => JSON.stringify(a)).join(', ')}]` : null, 'raw'], ['url', command ? null : url, undefined]);
      }
      let next = text;
      for (const [k, v, kd] of writes) next = setTableKey(next, table, k, v, kd);
      if (next === text) return { ok: true };
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.neox-tmp`;
      let mode = 0o600;
      try { mode = fs.statSync(file).mode & 0o777; } catch { /* 新文件 */ }
      fs.writeFileSync(tmp, next, { mode });
      fs.renameSync(tmp, file);
      return { ok: true };
    }
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const { neoxHome } = await import('@mevrel/kernel/platform/neoxHome.js');
    const { setTableKey, deleteTable, findTable } = await import('../../../director/tomlTables.js');
    const file = path.join(r.configDir.replace(/^~(?=$|\/)/, os.homedir()), 'config.toml');
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return { ok: false, error: '读不到 config.toml' }; }
    const table = `${r.kind === 'provider' ? 'model_providers' : 'mcp_servers'}.${r.name}`;
    if (!findTable(text.split('\n'), table)) return { ok: false, error: `config.toml 里没有 [${table}]` };
    let next = text;
    if (r.action === 'toggle' && typeof r.enabled === 'boolean') next = setTableKey(text, table, 'enabled', r.enabled ? 'true' : 'false', 'bool');
    else if (r.action === 'remove') {
      const d = deleteTable(text, table);
      next = d.text;
      if (d.removed) {
        const dir = neoxHome('director', 'table-backups');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `${Date.now()}-codex-${r.kind === 'provider' ? 'provider' : 'mcp'}-${r.name}.toml`), `# 从 ${file} 删掉的\n${d.removed}\n`, { mode: 0o600 });
      }
    } else return { ok: false, error: 'bad request' };
    if (next === text) return { ok: true };
    const tmp = `${file}.neox-tmp`;
    const mode = fs.statSync(file).mode & 0o777;
    fs.writeFileSync(tmp, next, { mode });
    fs.renameSync(tmp, file);
    return { ok: true };
  });

  /* E-07 原始配置文件 (只读, 密钥在主进程打码) */
  ipcMain.handle('agentHub:rawConfig', async (_e, agent: unknown, configDir: unknown) => {
    const fixed = agent === 'workbuddy' || agent === 'zcode' || agent === 'deepseek_harness' || agent === 'kimi_code' || agent === 'opencode' || agent === 'pi';
    if (typeof agent !== 'string' || typeof configDir !== 'string' || (!configDir && !fixed)) return null;
    const { rawConfig } = await import('../../../agentHub/agentProfile.js');
    const os = await import('node:os');
    return rawConfig(agent, configDir.replace(/^~(?=$|\/)/, os.homedir()));
  });
  /* 改一个配置项 (只认 settingsProxy 白名单, 改前备份, 可一键还原) */
  ipcMain.handle('agentHub:setSetting', async (_e, agent: unknown, req: unknown) => {
    const vendor = ({ codex: 'codex', claude_code: 'claude', antigravity: 'antigravity' } as Record<string, 'codex' | 'claude' | 'antigravity'>)[String(agent)];
    const r = req as { key?: unknown; value?: unknown; configDir?: unknown; restore?: unknown } | null;
    if (!vendor || !r) return { ok: false, error: 'bad request' };
    const { applyAgentSettings, restoreAgentSettings } = await import('../../../director/settingsProxy.js');
    if (r.restore === true) return restoreAgentSettings(vendor);
    if (typeof r.key !== 'string' || typeof r.value !== 'string') return { ok: false, error: 'bad request' };
    return applyAgentSettings({ vendor, ...(typeof r.configDir === 'string' && r.configDir ? { configDir: r.configDir } : {}) }, { [r.key]: r.value } as never);
  });

  /* A-09 详情页开着时盯这家的配置文件: 用户手改了 config.toml / settings.json → 通知界面重读 (防抖 600ms)。
   * 一个窗口同时只盯一个账号目录; 传空 = 停 */
  const watchers = new Map<number, () => void>();
  ipcMain.handle('agentHub:watchConfig', async (e, agent: unknown, configDir: unknown) => {
    const wcId = e.sender.id;
    watchers.get(wcId)?.();
    watchers.delete(wcId);
    if (typeof agent !== 'string' || typeof configDir !== 'string' || !configDir) return { ok: true };
    const fs = await import('node:fs');
    const path = await import('node:path');
    const os = await import('node:os');
    const dir = path.resolve(configDir.replace(/^~(?=$|\/)/, os.homedir()));
    const names = agent === 'codex' ? ['config.toml', 'auth.json'] : agent === 'claude_code' ? ['settings.json', '.claude.json', '.credentials.json'] : ['config.json', 'mcp_config.json'];
    const targets = agent === 'antigravity' ? [path.join(dir, 'config')] : [dir];
    let timer: NodeJS.Timeout | null = null;
    const ping = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => { if (!e.sender.isDestroyed()) e.sender.send('agentHub:configChanged', { agent, configDir }); }, 600);
    };
    const ws: Array<import('node:fs').FSWatcher> = [];
    for (const t of targets) {
      try { ws.push(fs.watch(t, (_ev, name) => { if (name && names.includes(String(name))) ping(); })); } catch { /* 目录不在 */ }
    }
    /* 默认 Claude 目录的 .claude.json 在家目录下 */
    if (agent === 'claude_code' && dir === path.join(os.homedir(), '.claude')) {
      try { ws.push(fs.watch(os.homedir(), (_ev, name) => { if (name === '.claude.json') ping(); })); } catch { /* */ }
    }
    const stop = () => { if (timer) clearTimeout(timer); for (const w of ws) { try { w.close(); } catch { /* */ } } };
    watchers.set(wcId, stop);
    e.sender.once('destroyed', () => { watchers.get(wcId)?.(); watchers.delete(wcId); });
    return { ok: true };
  });

  /* 控制台标签要敲的那一行 (账号目录 + 出口 + 新开 / 继续 / 恢复 / 登录) */
  ipcMain.handle('agentHub:consoleCommand', async (_e, agent: unknown, req: unknown) => {
    if (typeof agent !== 'string') return { ok: false, error: 'bad request' };
    const r = (req && typeof req === 'object' ? req : {}) as { configDir?: string; action?: string; cwd?: string; region?: unknown };
    if (r.region !== 'cn' && r.region !== 'global') delete r.region;
    const { consoleCommand } = await import('../../../agentHub/consoleCommand.js');
    const built = consoleCommand(agent, r as never);
    if (!built.ok) return built;
    const { expectedCountryGate } = await import('../../../agentHub/egressWatch.js');
    const NAMES: Record<string, string> = { codex: 'Codex', claude_code: 'Claude Code', antigravity: 'Antigravity', kimi_code: 'Kimi Code', opencode: 'OpenCode', pi: 'Pi', deepseek_harness: 'DeepSeek Harness', workbuddy: 'WorkBuddy', zcode: 'ZCode' };
    const name = NAMES[agent] ?? agent;
    const strict = await expectedCountryGate(agent, name, { forUser: true }).catch(() => null);
    if (strict) return { ok: false, error: strict, blocked: true };
    const v = await import('../../../director/vendors.js');
    const vendor = v.vendorOfAgentId(agent);
    if (vendor === 'codex' || vendor === 'claude' || vendor === 'antigravity') {
      const path = await import('node:path');
      const os = await import('node:os');
      const want = r.configDir ? path.resolve(r.configDir.replace(/^~(?=$|\/)/, os.homedir())) : null;
      const acc = (want ? v.listAccounts(vendor).find((x) => path.resolve(x.configDir) === want) : null) ?? v.preferredAccount(vendor);
      const { detectLogin } = await import('../../../director/login.js');
      const kind = vendor === 'antigravity' ? 'subscription' : detectLogin(acc).authKind;
      const { subscriptionNetworkGate } = await import('../../../director/networkGate.js');
      /* 退出登录只删本机凭据, 不连网 —— 不过闸 */
      if (r.action === 'logout') return built;
      const what = r.action === 'login' ? '登录' : r.action === 'continue' ? '接着上一次' : r.action === 'resume' ? '接着一个会话' : '开新会话';
      const msg = await subscriptionNetworkGate(agent, kind, r.action === 'login' ? 'login' : 'dispatch', {}, { task: `控制台 · ${what}`, cwd: r.cwd, kind: 'console' }).catch(() => null);
      if (msg) return { ok: false, error: msg.replace(/在 Agent Hub → 网络 里点「是我的网络」, 或在对话里说一声「这是我的网络」。$/, '确认是你自己的网络就点「再试一次」, 弹窗里选「是我的网络」。'), blocked: true };
    }
    return built;
  });
  /* 网络页: 按这家的出口设置测出口 IP + 测速 */
  ipcMain.handle('agentHub:netProbe', async (_e, agent: unknown, proxyUrl?: unknown, configDir?: unknown) => {
    if (typeof agent !== 'string') return null;
    const { probeAgentNetwork } = await import('../../../agentHub/netProbe.js');
    /* F-02 带 proxyUrl = 测一个还没保存的代理: 只要过格式校验的才测, 每个域名测 1 次求快; 'direct' = 测直连 */
    if (proxyUrl === 'direct') return probeAgentNetwork(agent, { direct: true, times: 1 });
    if (typeof proxyUrl === 'string' && proxyUrl) {
      if (!/^(https?|socks5h?|socks4):\/\/([^@\s/]+@)?[^\s:/]+:\d{1,5}\/?$/i.test(proxyUrl)) return null;
      return probeAgentNetwork(agent, { proxyUrl, times: 1 });
    }
    /* 12-16 带 configDir = 按这个账号实际的出口测 (账号设了单独出口就是它) */
    return probeAgentNetwork(agent, typeof configDir === 'string' && configDir ? { configDir } : {});
  });

  /* 12-16 网页授权: 浏览器清单 (隐私窗口排前) + 这个账号记下的选择 */
  ipcMain.handle('director:loginBrowsers', async (_e, req: unknown) => {
    const r = (req && typeof req === 'object' ? req : {}) as { agent?: unknown; configDir?: unknown; zh?: unknown };
    const lb = await import('../../../director/loginBrowser.js');
    const v = await import('../../../director/vendors.js');
    const vendor = typeof r.agent === 'string' ? v.vendorOfAgentId(r.agent) : undefined;
    const saved = vendor && typeof r.configDir === 'string' ? v.storedAccountFor(vendor, r.configDir)?.loginBrowser : undefined;
    const { pendingCodexLogin } = await import('../../../agentHub/codexLogin.js');
    return { options: lb.listLoginBrowsers(r.zh !== false), current: lb.resolveLoginBrowser(saved), pending: pendingCodexLogin() };
  });

  /* 12-16 Codex 网页授权 (app-server 给链接, 我们按选的浏览器开): start / reopen / cancel */
  ipcMain.handle('director:codexLogin', async (e, req: unknown) => {
    const r = (req && typeof req === 'object' ? req : {}) as { action?: unknown; configDir?: unknown; browser?: unknown };
    const cl = await import('../../../agentHub/codexLogin.js');
    const { shell } = await import('electron');
    const openSystem = (url: string) => { void shell.openExternal(url); };
    const lb = await import('../../../director/loginBrowser.js');
    const browser = typeof r.browser === 'string' && lb.listLoginBrowsers().some((o) => o.id === r.browser) ? r.browser : undefined;
    if (r.action === 'cancel') { cl.cancelCodexLogin(); return { ok: true }; }
    if (r.action === 'reopen') return cl.reopenCodexLogin(browser, openSystem);
    if (r.action !== 'start' || typeof r.configDir !== 'string' || !r.configDir) return { ok: false, error: 'bad request' };
    const v = await import('../../../director/vendors.js');
    const path = await import('node:path');
    const configDir = path.resolve(r.configDir);
    const account = v.listAccounts('codex').find((a) => path.resolve(a.configDir) === configDir);
    if (!account) return { ok: false, error: '没找到这个账号' };
    /* 跟控制台登录同一套闸: 期望出口国家 + 常用网络 */
    const { expectedCountryGate } = await import('../../../agentHub/egressWatch.js');
    const strict = await expectedCountryGate('codex', 'Codex', { forUser: true }).catch(() => null);
    if (strict) return { ok: false, error: strict, blocked: true };
    const { subscriptionNetworkGate } = await import('../../../director/networkGate.js');
    const gate = await subscriptionNetworkGate('codex', 'subscription', 'login', {}, { task: '网页授权', kind: 'console' }).catch(() => null);
    if (gate) return { ok: false, error: gate, blocked: true };
    const pick = browser ?? lb.resolveLoginBrowser(account.loginBrowser);
    if (browser && browser !== account.loginBrowser) v.patchStoredAccount('codex', account.id, { loginBrowser: browser });
    return cl.startCodexLogin({
      configDir, browser: pick, openSystem,
      onDone: (done) => {
        ovCache = null; /* 登好了: 下次要现探 */
        if (!e.sender.isDestroyed()) e.sender.send('director:login-done', { target: 'codex', accountId: account.id, ...done });
      },
    });
  });
  /* 派活被常用网络闸拦下 → 所有窗口弹窗; 有了结果 (点了 / 超时 / 停了) → 所有窗口收掉 */
  const broadcast = (ch: string, payload: unknown) => void import('electron').then(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(ch, payload);
  });
  void import('../../../director/networkGate.js').then(({ onGateBlocked, onGateResolved }) => {
    onGateBlocked((ev) => broadcast('director:gate-blocked', ev));
    onGateResolved((ids, decision) => broadcast('director:gate-resolved', { ids, decision }));
  });
  ipcMain.handle('director:gateDecide', async (_e, id: unknown, decision: unknown) => {
    if (typeof id !== 'string' || (decision !== 'trust' && decision !== 'deny')) return 0;
    const { decideGate } = await import('../../../director/networkGate.js');
    return decideGate(id, decision);
  });

  /* 实时额度 (11-26): Codex 问 app-server, 反重力问 ACP 拿档位; 账号 = 配置目录 */
  /*
   * H-04 Claude 额度: 只读本机 —— 会话记录里的 5 小时块 / 周窗口 token + 账本最近的额度事件;
   * 商业版大脑认得出套餐就估一个周窗口 % (标明是估算)。不调接口、不读密钥、不写文件。
   */
  ipcMain.handle('agentHub:claudeQuota', async (_e, configDir: unknown, force?: unknown) => {
    if (typeof configDir !== 'string' || !configDir) return null;
    const { claudeQuotaFor } = await import('../../../agentHub/claudeQuota.js');
    /* 11-28 晚: 用户开了「现查额度」才会出网 (先过网络闸), 默认关 = 跟以前一样只读本机 */
    return claudeQuotaFor(configDir, force === true);
  });
  /* C-22 CLI 新版: 装了的几家问 npm 最新版本 (6 小时缓存), 只回有新版的 */
  ipcMain.handle('agentHub:updates', async () => {
    const { hubStatus } = await import('../../../agentHub/status.js');
    const { cliUpdates } = await import('../../../agentHub/cliUpdate.js');
    const list = await hubStatus();
    return capped(cliUpdates(list.filter((a) => a.installed).map((a) => ({ id: a.id, version: a.version }))), 15_000, {});
  });
  ipcMain.handle('agentHub:changelog', async (_e, id: unknown) => {
    if (typeof id !== 'string') return null;
    const { hubStatus } = await import('../../../agentHub/status.js');
    const { cliUpdates } = await import('../../../agentHub/cliUpdate.js');
    const { cliChangelog } = await import('../../../agentHub/cliChangelog.js');
    const a = (await hubStatus()).find((x) => x.id === id);
    const u = a && (await cliUpdates([{ id, version: a.version }]))[id];
    if (!u) return null;
    return capped(cliChangelog(u.pkg, u.current, u.latest), 15_000, { repo: null, url: null, notes: [] });
  });
  /* 11-29 清单 9.3 端口面板: 本机在监听的 dev server (lsof / netstat + 真去 GET 一下), ⌘K 里列出来点了开浏览器页签 */
  ipcMain.handle('devPorts:list', async () => {
    const { listDevPorts } = await import('../../../agentHub/devPorts.js');
    return capped(listDevPorts(new Set([process.pid])), 6_000, []);
  });
  /* 11-28 晚 升级页: 升一家 (界面按勾选的一家家调, 用户已二次确认); npm 输出一行行推 agentHub:upgradeLine, 升完核版本号 */
  ipcMain.handle('agentHub:upgradeOne', async (e, id: unknown) => {
    if (typeof id !== 'string') return { ok: false, id: String(id), from: '', reason: 'exit', message: '参数不对', manual: '', tail: [] };
    const { hubStatus } = await import('../../../agentHub/status.js');
    const { cliUpdates } = await import('../../../agentHub/cliUpdate.js');
    const { runCliUpgrade } = await import('../../../agentHub/cliUpgrade.js');
    const { HUB_AGENTS } = await import('../../../agentHub/catalog.js');
    const { buildAgentEnv, resolveOnPath } = await import('../../../plugins/externalAgent/launchEnv.js');
    const { detectExternalAgent, forgetDetect } = await import('../../../plugins/externalAgent/runner.js');
    const a = (await hubStatus()).find((x) => x.id === id);
    const def = HUB_AGENTS.find((x) => x.id === id)?.def;
    const u = a && (await cliUpdates([{ id, version: a.version }]))[id];
    if (!a || !def || !u) return { ok: false, id, from: a?.version ?? '', reason: 'exit', message: '已经是最新版, 或者不是 npm 装的', manual: '', tail: [] };
    const env = buildAgentEnv(def);
    return runCliUpgrade({ id, ...u }, {
      npmPath: () => resolveOnPath('npm', env),
      env: () => env,
      probeVersion: async () => { forgetDetect(id); return (await detectExternalAgent(def)).version ?? null; },
      onLine: (line) => { try { e.sender.send('agentHub:upgradeLine', { id, line }); } catch { /* 窗口关了 */ } },
    });
  });
  /* C-24 网络请求日志: 最近 24 小时 (最多回 4000 条, 新的在前) */
  ipcMain.handle('netLog:read', async () => {
    const { readNetLog } = await import('../services/netRequestLog.js');
    return readNetLog().slice(-4000).reverse();
  });
  /* D-03 弹出 / 收起顶栏额度面板 (Hub 里也能点开同一个面板; 测试用) */
  ipcMain.handle('quotaPopover:toggle', async () => {
    const { toggleMenuBarQuota } = await import('../services/macMenuBarTray.js');
    return toggleMenuBarQuota();
  });
  /* D-05 顶栏显示偏好: 显不显示 % / 盯哪一家 */
  ipcMain.handle('quotaPopover:pref', async (_e, patch: unknown) => {
    const { readMenubarPref, writeMenubarPref } = await import('../services/quotaPopover.js');
    if (!patch || typeof patch !== 'object') return readMenubarPref();
    const p = patch as Record<string, unknown>;
    return writeMenubarPref({
      ...(typeof p.show === 'boolean' ? { show: p.show } : {}),
      ...(typeof p.agent === 'string' && /^[a-z_]{1,32}$/.test(p.agent) ? { agent: p.agent } : {}),
      ...(p.metric === 'used' || p.metric === 'left' ? { metric: p.metric } : {}),
    });
  });
  ipcMain.handle('quotaPopover:resize', async (_e, h: unknown) => {
    const { resizeQuotaPopover } = await import('../services/quotaPopover.js');
    resizeQuotaPopover(Number(h));
  });
  /* D-04 顶栏额度面板里点「在 Neox 打开」: 收面板 → 主窗口到前台 → 让它打开 Agent Hub 的那一家 */
  ipcMain.handle('quotaPopover:openAgent', async (_e, agentId: unknown) => {
    if (typeof agentId !== 'string') return false;
    const { BrowserWindow, app } = await import('electron');
    const { hideQuotaPopover } = await import('../services/quotaPopover.js');
    hideQuotaPopover();
    /* 主窗口 = 不是面板的里面最大的那个 (宠物 / 覆盖层这类小窗排除) */
    const main = BrowserWindow.getAllWindows()
      .filter((w) => !w.isDestroyed() && !w.webContents.getURL().includes('quotaPopover=1'))
      .sort((a, b) => b.getBounds().width * b.getBounds().height - a.getBounds().width * a.getBounds().height)[0];
    if (!main) return false;
    if (main.isMinimized()) main.restore();
    main.show(); main.focus(); app.focus({ steal: true });
    main.webContents.send('hub:open-agent', { agentId });
    return true;
  });
  /* O-11 额度总览 (状态栏悬浮窗 / Hub 顶上那一条): 每家一行 —— 只读缓存 + 本机文件; force = 现问一遍 */
  ipcMain.handle('agentHub:quotaRoster', async (_e, force?: unknown) => {
    const { quotaRoster } = await import('../../../agentHub/quotaRoster.js');
    try { return await capped(quotaRoster(force === true), force === true ? 40_000 : 12_000, []); } catch { return []; }
  });
  /* G-06 调用页「最近派活」: 账本里这家最近 10 次 (30 天内) —— 结果 / 耗时 / token / 哪个会话派的 */
  ipcMain.handle('agentHub:recentRuns', async (_e, agent: unknown) => {
    if (typeof agent !== 'string') return [];
    const { readLedger } = await import('../../../director/ledger.js');
    const { recentRunsOf } = await import('../../../agentHub/recentRuns.js');
    return recentRunsOf(readLedger({ since: Date.now() - 30 * 86_400_000 }), agent);
  });
  ipcMain.handle('agentHub:liveQuota', async (_e, vendor: unknown, configDir: unknown, force?: unknown) => {
    if ((vendor !== 'codex' && vendor !== 'antigravity') || typeof configDir !== 'string' || !configDir) return null;
    const os = await import('node:os');
    const dir = configDir.startsWith('~/') ? `${os.homedir()}${configDir.slice(1)}` : configDir;
    const { liveQuota } = await import('../../../agentHub/liveQuota.js');
    return liveQuota(vendor, dir, force === true);
  });

  /* A-19 OpenCode / Pi 接 DeepSeek: 可选的来源 = Neox 里配好的模型服务 (只给名字 / 地址主机 / 模型, 不给 Key) + 它已经接好的 */
  const DS_TARGETS = new Set(['opencode', 'pi']);
  const agentConfigHome = () => process.env.NEOX_AGENT_CONFIG_HOME || undefined;
  ipcMain.handle('agentHub:deepseekSources', async (_e, target: unknown) => {
    if (typeof target !== 'string' || !DS_TARGETS.has(target)) return { providers: [], existing: [] };
    const { configService } = await import('@mevrel/platform/platform/configService.js');
    const { existingDeepSeek } = await import('../../../agentHub/deepseekSetup.js');
    const providers = (configService.getProviders() ?? [])
      .filter((p: any) => p?.baseUrl && /^https?:/.test(p.baseUrl) && (p.protocol ?? 'openai') !== 'anthropic')
      .map((p: any) => {
        const models: string[] = (p.models ?? []).map((m: any) => (typeof m === 'string' ? m : m?.id)).filter(Boolean);
        const ds = [p.defaultModel, ...models].find((m: string | undefined) => /deepseek/i.test(m ?? ''));
        return { id: p.id, name: p.name, host: (() => { try { return new URL(p.baseUrl).host; } catch { return p.baseUrl; } })(), model: ds, hasKey: !!p.apiKey };
      })
      .filter((p: { model?: string; hasKey: boolean }) => p.model && p.hasKey);
    return { providers, existing: existingDeepSeek(target as 'opencode' | 'pi', agentConfigHome()) };
  });
  ipcMain.handle('agentHub:deepseekSetup', async (_e, target: unknown, req: unknown) => {
    if (typeof target !== 'string' || !DS_TARGETS.has(target) || !req || typeof req !== 'object') return { ok: false, error: 'bad request' };
    const r = req as { neoxProviderId?: string; baseUrl?: string; apiKey?: string; model?: string };
    const { setupDeepSeek, DEEPSEEK_OFFICIAL_BASE } = await import('../../../agentHub/deepseekSetup.js');
    let input: { providerId: string; name?: string; baseUrl: string; apiKey: string; model: string };
    if (r.neoxProviderId) {
      const { configService } = await import('@mevrel/platform/platform/configService.js');
      const p: any = configService.getProvider(String(r.neoxProviderId));
      if (!p?.apiKey || !p?.baseUrl) return { ok: false, error: '这个模型服务没有 Key' };
      const slug = String(p.name ?? p.id).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'deepseek';
      input = { providerId: slug, name: p.name, baseUrl: p.baseUrl, apiKey: p.apiKey, model: String(r.model ?? p.defaultModel ?? '') };
    } else {
      const baseUrl = String(r.baseUrl || DEEPSEEK_OFFICIAL_BASE);
      input = { providerId: /api\.deepseek\.com/.test(baseUrl) ? 'deepseek' : 'deepseek-custom', name: 'DeepSeek', baseUrl, apiKey: String(r.apiKey ?? ''), model: String(r.model ?? '') };
    }
    const res = setupDeepSeek(target as 'opencode' | 'pi', { ...input, home: agentConfigHome() });
    if (!res.ok) return res;
    /* 派活默认就用它: Hub 里这个 Agent 的模型设成 渠道/模型 */
    const { saveHubAgentSettings } = await import('../../../agentHub/settings.js');
    saveHubAgentSettings(target, { model: res.modelRef });
    return { ok: true, file: res.file, backup: res.backup, modelRef: res.modelRef };
  });
}
