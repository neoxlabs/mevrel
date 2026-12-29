
import * as path from 'path';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import { getDatabase } from '@mevrel/platform/platform/database.js';
import { markGoneMembers } from './teamLiveness.js';

/** paused: 外因停下 (网络断了 / 被限流 / 服务一时不可用), 不是没做成 —— 改动留着, 能接着干 */
export type MemberStatus = 'running' | 'completed' | 'failed' | 'aborted' | 'stalled' | 'interrupted' | 'paused';
export type PauseReason = 'network' | 'rate_limit' | 'upstream';

/**
 * 运行错误是不是外因、一会儿就好的那类 —— 是就返回原因, 成员记「暂停」而不是「没做成」。
 * 登录 / 额度 / 配置这些用户要动手的不算 (照样是没做成, 并说清原因)。
 */
export function pauseReasonOf(error: string | undefined): PauseReason | undefined {
  const e = String(error ?? '').split('\n')[0];
  if (!e) return undefined;
  if (/\b(401|403)\b|unauthori[sz]ed|forbidden|invalid.{0,12}(api.?key|token)|not logged in|login|insufficient|quota|balance|billing|余额|额度|登录/i.test(e)) return undefined;
  if (/\b429\b|rate.?limit|too many requests|限流/i.test(e)) return 'rate_limit';
  if (/ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EPIPE|socket hang up|socket disconnected|network (error|socket)|connection (error|reset|closed)|fetch failed|TLS|网络/i.test(e)) return 'network';
  if (/\b(500|502|503|504|529)\b|overloaded|service unavailable|bad gateway|gateway timeout|server error|服务繁忙/i.test(e)) return 'upstream';
  return undefined;
}

export type TeamEventKind =
  | 'roles_set'      // 分工: 角色 → 模型
  | 'member_start'   // 派出一个成员
  | 'file_write'     // 成员 (或统筹) 真实写了一个文件
  | 'check_run'      // 成员 (或统筹) 真实执行了一条检查类命令
  | 'member_done'    // 成员收尾 (完成 / 失败 / 中止)
  | 'stall'          // 成员长时间没动静
  | 'queued'         // 超过并发上限, 进了排队
  | 'dequeued'       // 排队的开跑了 (或被取消)
  | 'member_interrupted'
  | 'member_resume'  // 外部成员 (Codex / Claude Code …) 这一轮留下的续上信息: 它自己的会话 id / 副本 (重启后也能接上)
  | 'alive';         // 派出这些成员 / 排队的 runtime 还活着 (看门狗每分钟报一次平安, 见 teamLiveness.ts)

export interface TeamEvent {
  teamId: string;
  memberId: string;
  kind: TeamEventKind;
  at: number;
  data: Record<string, unknown>;
}

export interface TeamRole {
  role: string;
  model: string;
  providerId?: string;
  note?: string;
}

export interface CheckRun {
  command: string;
  ok: boolean;
  tail: string;
  at: number;
}

export interface MemberView {
  memberId: string;
  /** 'lead' = 统筹 (主 Agent) */
  isLead: boolean;
  role?: string;
  model?: string;
  agentType?: string;
  /** 能不能执行命令 (跑测试 / 构建) —— 派活时主 Agent 要知道 */
  canExec?: boolean;
  description?: string;
  childSessionId?: string;
  status: MemberStatus;
  /** status = paused 时: 为什么停 */
  pauseReason?: PauseReason;
  startedAt: number;
  endedAt?: number;
  lastActivityAt: number;
  /** 绝对路径 → 写了几次 / 最后一次时间 */
  files: Map<string, { count: number; lastAt: number }>;
  lastCheck?: CheckRun;
  checkCount: number;
  /** 成员收尾时自己说的 (截断) —— 跟 lastCheck 并列显示, 不当事实 */
  claim?: string;
  task?: string;
  /** 第几轮: 首次派出 = 1, 每次「接着干 / 返工」+1 */
  rounds: number;
  interruptNoted?: boolean;
  /** 工具调用次数 (= 走了几步); 收尾时落进 member_done, 重启后也在 */
  steps: number;
  /** 最近的工具调用时刻 (只在内存, 最多 240 个) —— 画活跃度 */
  activity: number[];
  /** token 用量 (非缓存输入 / 输出 / 缓存读); 收尾时落进 member_done */
  tokens: { input: number; output: number; cacheRead: number };
  /** 派出它的 runtime 最后一次报平安 (alive 事件) */
  aliveAt?: number;
  /** 外部成员接着干要的: 哪个执行者、在哪跑、它自己的会话 id (member_resume, 重放即恢复) */
  external?: ExternalMemberResume;
  /** 在等调用上限的空位 (「Pi 1/1 在跑」): 不是卡住, 统筹别重派; 拿到空位就清掉。只在内存 */
  waitingSlot?: string;
}

export interface ExternalMemberResume {
  executorId: string;
  workDir?: string;
  description: string;
  teamRole?: string;
  resume?: { id?: string; worktree?: { path: string; branch: string } };
}

export interface TeamView {
  teamId: string;
  roles: TeamRole[];
  members: Map<string, MemberView>;
  /** 排队中的派发 (key → 任务说明 / 角色) */
  queued: Map<string, { description: string; role?: string; at: number; aliveAt?: number }>;
  /** 每来一条事件 +1; 看板摘要据此判断「有没有变化」 */
  version: number;
}

/* ─────────────────────────── 存储 ─────────────────────────── */

/** 落盘接口 —— 生产用 SQLite, 测试 / 没有数据库的宿主用内存 */
export interface TeamEventSink {
  append(ev: TeamEvent): void;
  load(teamId: string): TeamEvent[];
  /** 哪些会话有账本 (启动时用来识别子会话 → 团队) */
  hasTeam(teamId: string): boolean;
  /** 在这个时刻之后有过记录的团队 (重启后找「被打断的团队」用) */
  teamsActiveSince(at: number): string[];
}

export class MemoryTeamEventSink implements TeamEventSink {
  private events: TeamEvent[] = [];
  append(ev: TeamEvent): void { this.events.push(ev); }
  load(teamId: string): TeamEvent[] { return this.events.filter((e) => e.teamId === teamId); }
  hasTeam(teamId: string): boolean { return this.events.some((e) => e.teamId === teamId); }
  teamsActiveSince(at: number): string[] { return [...new Set(this.events.filter((e) => e.at >= at).map((e) => e.teamId))]; }
}

type RawDb = { exec(sql: string): void; prepare(sql: string): { run(...a: unknown[]): unknown; all(...a: unknown[]): unknown[]; get(...a: unknown[]): unknown } };

export class SqliteTeamEventSink implements TeamEventSink {
  private ready = false;
  constructor(private readonly raw: () => RawDb | null) {}

  private db(): RawDb | null {
    const db = this.raw();
    if (!db) return null;
    if (!this.ready) {
      /* 幂等建表 (跟 image_turns 等同一做法): 首次用到才建, 没组过队的库不会多出表 */
      db.exec(`
        CREATE TABLE IF NOT EXISTS team_events (
          id        INTEGER PRIMARY KEY AUTOINCREMENT,
          team_id   TEXT NOT NULL,
          member_id TEXT NOT NULL,
          kind      TEXT NOT NULL,
          at        INTEGER NOT NULL,
          data      TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_team_events_team ON team_events(team_id, id);
      `);
      this.ready = true;
    }
    return db;
  }

  append(ev: TeamEvent): void {
    try {
      this.db()?.prepare('INSERT INTO team_events (team_id, member_id, kind, at, data) VALUES (?, ?, ?, ?, ?)')
        .run(ev.teamId, ev.memberId, ev.kind, ev.at, JSON.stringify(ev.data));
    } catch (err) {
      cliLogger.warn('TEAM', `账本落盘失败 (内存里照常): ${(err as Error).message}`);
    }
  }

  load(teamId: string): TeamEvent[] {
    try {
      const rows = (this.db()?.prepare('SELECT team_id, member_id, kind, at, data FROM team_events WHERE team_id = ? ORDER BY id').all(teamId) ?? []) as Array<{ team_id: string; member_id: string; kind: string; at: number; data: string }>;
      return rows.map((r) => ({ teamId: r.team_id, memberId: r.member_id, kind: r.kind as TeamEventKind, at: r.at, data: safeJson(r.data) }));
    } catch (err) {
      cliLogger.warn('TEAM', `账本读取失败: ${(err as Error).message}`);
      return [];
    }
  }

  hasTeam(teamId: string): boolean {
    try {
      return !!this.db()?.prepare('SELECT 1 FROM team_events WHERE team_id = ? LIMIT 1').get(teamId);
    } catch {
      return false;
    }
  }

  teamsActiveSince(at: number): string[] {
    try {
      const rows = (this.db()?.prepare('SELECT DISTINCT team_id FROM team_events WHERE at >= ?').all(at) ?? []) as Array<{ team_id: string }>;
      return rows.map((r) => r.team_id);
    } catch {
      return [];
    }
  }
}

function safeJson(s: string): Record<string, unknown> {
  try { return JSON.parse(s) ?? {}; } catch { return {}; }
}

/* ─────────────────────────── 账本 ─────────────────────────── */

export const LEAD_MEMBER_ID = 'lead';

/** 检查类命令 —— 只有这些算「真实跑过的检查」, 普通 ls / cat 不进看板 */
/** 测试 / 构建结果里真正说明结果的那种行 (pytest / jest / vitest / go / tsc / cargo) */
const RESULT_LINE_RE = /\b\d+\s+(passed|failed|errors?|skipped)\b|\bTests?:?\s+\d+|\bFAILED\b|\bERROR\b|\bok\s+\S+\s+[\d.]+s\b|\bFAIL\b|error TS\d+|Found \d+ errors?|test result:/i;
/** 工具自己加的装饰行 (分隔线、进度条、exit=0 之类) —— 不是命令的输出 */
const DECORATION_RE = /^[\s━─═=\-_.|·•]*$|^exit=\d+$|^\[?\d+%\]?$/;

export function summarizeCheckOutput(output: string): string {
  const lines = output.split('\n')
    .flatMap((l) => l.split(' | '))
    .map((l) => l.replace(/\x1b\[[0-9;]*m/g, '').replace(/^[=\-\s]+|[=\-\s]+$/g, '').trim())
    .filter((l) => l && !DECORATION_RE.test(l));
  const result = [...lines].reverse().find((l) => RESULT_LINE_RE.test(l));
  return (result ?? lines.slice(-2).join(' | ')).slice(0, 200);
}

const CHECK_COMMAND_RE = new RegExp([
  String.raw`(?:^|[\s;&|(])(?:\S*/)?(?:pytest|py\.test|jest|vitest|mocha|tsc|eslint|ruff|mypy|phpunit|rspec|ctest)(?=$|\s)`,
  String.raw`python3?\s+-m\s+(?:pytest|unittest)\b`,
  String.raw`\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:test|build|lint|typecheck)\b`,
  String.raw`\bgo\s+(?:test|build|vet)\b`,
  String.raw`\bcargo\s+(?:test|build|check|clippy)\b`,
  String.raw`\b(?:mvn|gradle|gradlew)\s`,
  String.raw`(?:^|[\s;&|])make(?=$|\s)`,
  String.raw`\bdotnet\s+(?:test|build)\b`,
].join('|'), 'i');

const SHELL_TOOL_NAMES = new Set(['execute_shell', 'bash', 'shell', 'run_command', 'execute_command']);
const WRITE_TOOL_NAMES = new Set(['write_file', 'edit', 'edit_file', 'multi_edit', 'apply_patch', 'delete_file', 'rename_file', 'move_file']);

export function writtenPaths(event: { targetPath?: string; args?: any }, workDir?: string): string[] {
  const raw: unknown[] = [event.targetPath, event.args?.file_path, event.args?.path, event.args?.filePath];
  if (Array.isArray(event.args?.files)) {
    for (const f of event.args.files) raw.push(f?.file_path ?? f?.path ?? f?.filePath);
  }
  const out = new Set<string>();
  for (const r of raw) {
    if (typeof r !== 'string') continue;
    const p = normalizeTeamPath(r, workDir);
    if (p) out.add(p);
  }
  return [...out];
}

export function normalizeTeamPath(p: string, workDir?: string): string {
  const raw = p.trim();
  if (!raw) return '';
  const abs = path.isAbsolute(raw) ? raw : path.resolve(workDir || process.cwd(), raw);
  const norm = path.normalize(abs).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

export class TeamLedger {
  private teams = new Map<string, TeamView>();
  /** 子会话 id → (团队, 成员) */
  private childIndex = new Map<string, { teamId: string; memberId: string }>();
  /** 已知没有账本的会话 (省得每次工具调用都查库) */
  private noTeam = new Set<string>();
  /** 本实例 (这个 runtime) 亲手派出的成员 / 排队 (团队\0编号) —— 只有它们由本实例报平安, 也不会被本实例判「不在了」 */
  private ownedMembers = new Set<string>();
  private ownedQueue = new Set<string>();
  private listeners = new Set<(teamId: string, view: TeamView) => void>();

  constructor(
    private readonly sink: TeamEventSink,
    private readonly now: () => number = Date.now,
    private readonly bootAt: number = Date.now() - Math.round(process.uptime() * 1000),
  ) {}

  /* ── 查询 ── */

  /** 这个会话属于哪个团队、是谁。没组队返回 null (绝大多数会话走这条, 只查一次) */
  resolve(sessionId: string | undefined): { teamId: string; memberId: string } | null {
    if (!sessionId) return null;
    const child = this.childIndex.get(sessionId);
    if (child) return child;
    if (this.teams.has(sessionId)) return { teamId: sessionId, memberId: LEAD_MEMBER_ID };
    if (this.noTeam.has(sessionId)) return null;
    if (this.sink.hasTeam(sessionId)) {
      this.view(sessionId);
      return { teamId: sessionId, memberId: LEAD_MEMBER_ID };
    }
    this.noTeam.add(sessionId);
    return null;
  }

  /** 团队视图 (首次访问时从账本重放) */
  view(teamId: string): TeamView {
    let v = this.teams.get(teamId);
    if (v) return v;
    v = { teamId, roles: [], members: new Map(), queued: new Map(), version: 0 };
    this.teams.set(teamId, v);
    this.noTeam.delete(teamId);
    for (const ev of this.sink.load(teamId)) this.apply(v, ev);
    for (const m of v.members.values()) {
      if ((m.status === 'running' || m.status === 'stalled') && !m.isLead && m.startedAt < this.bootAt) m.status = 'interrupted';
    }
    for (const [key, q] of v.queued) if (q.at < this.bootAt) v.queued.delete(key);
    /* 进程没重启、但派它的 runtime 没了 (换工作区 / worker 崩了重建): 好几分钟没报平安也没动静 —— 同样标中断 */
    markGoneMembers(v, this.now(), (kind, id) => this.owns(kind, teamId, id));
    return v;
  }

  private owns(kind: 'member' | 'queue', teamId: string, id: string): boolean {
    return (kind === 'member' ? this.ownedMembers : this.ownedQueue).has(`${teamId}\0${id}`);
  }

  /**
   * 报平安: 本实例派出的、还在跑的成员和还在排的队, 每个团队记一条 alive (看门狗每分钟调一次)。
   * 别人 (主进程只读重放 / 换上来的新 runtime) 据此分得清「还在跑」和「派它的 runtime 已经没了」。
   */
  heartbeat(): void {
    for (const v of this.teams.values()) {
      const members = [...v.members.values()]
        .filter((m) => !m.isLead && (m.status === 'running' || m.status === 'stalled') && this.owns('member', v.teamId, m.memberId))
        .map((m) => m.memberId);
      const queued = [...v.queued.keys()].filter((k) => this.owns('queue', v.teamId, k));
      if (members.length === 0 && queued.length === 0) continue;
      this.record({ teamId: v.teamId, memberId: LEAD_MEMBER_ID, kind: 'alive', at: this.now(), data: { members, queued } });
    }
  }

  /** 已加载的团队里, 不是本实例派的、派它的 runtime 已经不在了的成员标中断 (先拿账本原始事件复核, 别的 runtime 报的平安只在库里) */
  dropGone(): void {
    const now = this.now();
    for (const v of this.teams.values()) {
      if (markGoneMembers(v, now, (kind, id) => this.owns(kind, v.teamId, id), () => this.sink.load(v.teamId))) {
        v.version += 1;
        for (const fn of this.listeners) { try { fn(v.teamId, v); } catch { /* ignore */ } }
      }
    }
  }

  hasTeam(teamId: string): boolean {
    return this.resolve(teamId)?.teamId === teamId;
  }

  interruptedTeams(withinMs: number): Array<{ teamId: string; members: MemberView[] }> {
    const out: Array<{ teamId: string; members: MemberView[] }> = [];
    for (const teamId of this.sink.teamsActiveSince(this.bootAt - withinMs)) {
      const members = [...this.view(teamId).members.values()].filter((m) => m.status === 'interrupted' && !m.interruptNoted);
      if (members.length > 0) out.push({ teamId, members });
    }
    return out;
  }

  noteInterrupted(teamId: string, memberId: string): void {
    this.record({ teamId, memberId, kind: 'member_interrupted', at: this.now(), data: {} });
  }

  runningMembers(teamId: string): MemberView[] {
    return [...this.view(teamId).members.values()].filter((m) => !m.isLead && m.status === 'running');
  }

  /** 正在跑、并且写过这个文件的其他成员 */
  runningWritersOf(teamId: string, absPath: string, exceptMemberId?: string): MemberView[] {
    return this.runningMembers(teamId).filter((m) => m.memberId !== exceptMemberId && m.files.has(absPath));
  }

  roleModel(teamId: string, role: string | undefined): TeamRole | undefined {
    if (!role) return undefined;
    const want = role.trim().toLowerCase();
    return this.view(teamId).roles.find((r) => r.role.trim().toLowerCase() === want);
  }

  subscribe(fn: (teamId: string, view: TeamView) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  /* ── 写入 ── */

  setRoles(teamId: string, roles: TeamRole[]): void {
    this.record({ teamId, memberId: LEAD_MEMBER_ID, kind: 'roles_set', at: this.now(), data: { roles } });
  }

  memberStart(teamId: string, info: {
    memberId: string; childSessionId?: string; role?: string; model?: string; agentType?: string;
    canExec?: boolean; description?: string; task?: string;
  }): void {
    const { memberId, task, ...rest } = info;
    this.ownedMembers.add(`${teamId}\0${memberId}`);
    this.record({ teamId, memberId, kind: 'member_start', at: this.now(), data: { ...rest, ...(task ? { task: task.slice(0, 4000) } : {}) } });
  }

  memberDone(teamId: string, memberId: string, status: Exclude<MemberStatus, 'running' | 'stalled' | 'interrupted'>, claim?: string, pauseReason?: PauseReason): void {
    const m = this.view(teamId).members.get(memberId);
    /* 被判过卡住的成员后来交付了也要收尾 —— 只认 running 的话它会永远挂着「卡住」 */
    if (!m || (m.status !== 'running' && m.status !== 'stalled')) return;
    this.record({ teamId, memberId, kind: 'member_done', at: this.now(), data: {
      status, claim: claim ? claim.slice(0, 600) : undefined,
      ...(status === 'paused' && pauseReason ? { pauseReason } : {}),
      /* 只在内存里的计量收尾时落一次 —— 重启后已交付成员的步数 / 用量还在 */
      steps: m.steps, tokens: { ...m.tokens },
    } });
  }

  memberExternalResume(teamId: string, memberId: string, info: ExternalMemberResume): void {
    this.record({ teamId, memberId, kind: 'member_resume', at: this.now(), data: { ...info } });
  }

  queued(teamId: string, key: string, description: string, role?: string): void {
    this.ownedQueue.add(`${teamId}\0${key}`);
    this.record({ teamId, memberId: LEAD_MEMBER_ID, kind: 'queued', at: this.now(), data: { key, description, role } });
  }

  dequeued(teamId: string, key: string): void {
    if (!this.view(teamId).queued.has(key)) return;
    this.record({ teamId, memberId: LEAD_MEMBER_ID, kind: 'dequeued', at: this.now(), data: { key } });
  }

  /** 成员有动静 (任何工具调用结束) —— 只更新内存里的「最后动静」, 不落盘, 不算看板变化 */
  touch(sessionId: string | undefined): void {
    const who = this.resolve(sessionId);
    if (!who || who.memberId === LEAD_MEMBER_ID) return;
    const m = this.teams.get(who.teamId)?.members.get(who.memberId);
    if (m && (m.status === 'running' || m.status === 'stalled')) {
      m.lastActivityAt = this.now();
      if (m.status === 'stalled') m.status = 'running';
    }
  }

  /** 所有已加载团队里在跑的成员 (看门狗扫描用) */
  allRunning(): Array<{ teamId: string; member: MemberView }> {
    const out: Array<{ teamId: string; member: MemberView }> = [];
    for (const v of this.teams.values()) {
      for (const m of v.members.values()) if (!m.isLead && m.status === 'running') out.push({ teamId: v.teamId, member: m });
    }
    return out;
  }

  /** 系统睡过一觉: 所有在跑成员的「最后动静」从醒来算起, 睡着的时间不算没动静 */
  resetActivityClocks(): void {
    const t = this.now();
    for (const { member } of this.allRunning()) member.lastActivityAt = t;
  }

  /**
   * 外部成员在等调用上限的空位 (note = 「Pi 1/1 在跑」) / 拿到了 (null)。
   * 只在内存: 排队是这一轮的事, 重启后成员本身就中断了。等着的时候不算卡住。
   */
  setWaitingSlot(sessionId: string | undefined, note: string | null): void {
    const who = this.resolve(sessionId);
    if (!who || who.memberId === LEAD_MEMBER_ID) return;
    const m = this.teams.get(who.teamId)?.members.get(who.memberId);
    if (!m || (m.status !== 'running' && m.status !== 'stalled')) return;
    const next = note ?? undefined;
    if (next === m.waitingSlot) return;
    m.waitingSlot = next;
    m.lastActivityAt = this.now();
    if (m.status === 'stalled') m.status = 'running';
    this.bump(who.teamId);
  }

  memberStalled(teamId: string, memberId: string, idleMs: number): void {
    const m = this.view(teamId).members.get(memberId);
    if (!m || m.status !== 'running' || m.waitingSlot) return;
    this.record({ teamId, memberId, kind: 'stall', at: this.now(), data: { idleMs } });
  }

  /**
   * 工具调用结束 —— 从真实事件里采集写文件 / 检查命令。
   * 不属于任何团队的会话直接返回 (绝大多数情况)。
   */
  observeToolEnd(sessionId: string | undefined, event: { name?: string; success?: boolean; targetPath?: string; args?: any; output?: string }, workDir?: string): void {
    const who = this.resolve(sessionId);
    if (!who) return;
    this.touch(sessionId);
    if (who.memberId !== LEAD_MEMBER_ID) this.countStep(who.teamId, who.memberId);
    const name = String(event.name || '').toLowerCase();
    if (WRITE_TOOL_NAMES.has(name) && event.success !== false) {
      for (const p of writtenPaths(event, workDir)) {
        this.record({ teamId: who.teamId, memberId: who.memberId, kind: 'file_write', at: this.now(), data: { path: p } });
      }
      return;
    }
    if (SHELL_TOOL_NAMES.has(name)) {
      const command = String(event.args?.command ?? event.args?.cmd ?? '').trim();
      if (!command || !CHECK_COMMAND_RE.test(command)) return;
      const tail = summarizeCheckOutput(String(event.output ?? ''));
      this.record({ teamId: who.teamId, memberId: who.memberId, kind: 'check_run', at: this.now(), data: { command: command.slice(0, 200), ok: event.success !== false, tail } });
    }
  }

  /* ── 内部 ── */

  /* ── 只在内存里的计量 (步数 / 活跃度 / token): 不每次落盘, 收尾时随 member_done 落一次 ── */

  private notifyLater = new Map<string, ReturnType<typeof setTimeout>>();
  /** 计量变了: 合并 1 秒内的变化再通知一次 (工具调用 / token 很密, 每次都推会把界面推卡) */
  private bump(teamId: string): void {
    if (this.notifyLater.has(teamId)) return;
    const t = setTimeout(() => {
      this.notifyLater.delete(teamId);
      const v = this.teams.get(teamId);
      if (!v) return;
      for (const fn of this.listeners) { try { fn(teamId, v); } catch { /* ignore */ } }
    }, 1000);
    (t as { unref?: () => void }).unref?.();
    this.notifyLater.set(teamId, t);
  }

  private countStep(teamId: string, memberId: string): void {
    const m = this.teams.get(teamId)?.members.get(memberId);
    if (!m) return;
    m.steps += 1;
    m.activity.push(this.now());
    if (m.activity.length > 240) m.activity.splice(0, m.activity.length - 240);
    this.bump(teamId);
  }

  /** 成员一次模型请求的用量 (子会话的 token_usage 事件) */
  noteTokens(teamId: string, memberId: string, u: { input?: number; output?: number; cacheRead?: number }): void {
    const m = this.view(teamId).members.get(memberId);
    if (!m) return;
    m.tokens.input += Math.max(0, u.input ?? 0);
    m.tokens.output += Math.max(0, u.output ?? 0);
    m.tokens.cacheRead += Math.max(0, u.cacheRead ?? 0);
    this.bump(teamId);
  }

  private record(ev: TeamEvent): void {
    const v = this.view(ev.teamId);
    this.sink.append(ev);
    this.apply(v, ev);
    for (const fn of this.listeners) {
      try { fn(ev.teamId, v); } catch { /* 监听方出错不影响账本 */ }
    }
  }

  private member(v: TeamView, memberId: string, at: number): MemberView {
    let m = v.members.get(memberId);
    if (!m) {
      m = {
        memberId, isLead: memberId === LEAD_MEMBER_ID, status: 'running',
        startedAt: at, lastActivityAt: at, files: new Map(), checkCount: 0, rounds: 0,
        steps: 0, activity: [], tokens: { input: 0, output: 0, cacheRead: 0 },
      };
      v.members.set(memberId, m);
    }
    return m;
  }

  private apply(v: TeamView, ev: TeamEvent): void {
    v.version += 1;
    const d = ev.data as any;
    switch (ev.kind) {
      case 'roles_set':
        v.roles = Array.isArray(d.roles) ? d.roles : [];
        return;
      case 'member_start': {
        const m = this.member(v, ev.memberId, ev.at);
        /* 同一个成员再次开跑 (接着干 / 返工): 文件、检查记录都保留, 轮次 +1; 原任务没新给就沿用 */
        Object.assign(m, {
          role: d.role ?? m.role, model: d.model ?? m.model, agentType: d.agentType ?? m.agentType, canExec: d.canExec ?? m.canExec,
          description: d.description ?? m.description, childSessionId: d.childSessionId ?? m.childSessionId,
          task: typeof d.task === 'string' ? d.task : m.task,
          status: 'running' as MemberStatus, startedAt: ev.at, endedAt: undefined, lastActivityAt: ev.at,
          claim: undefined, rounds: m.rounds + 1, interruptNoted: false,
        });
        if (typeof d.childSessionId === 'string') this.childIndex.set(d.childSessionId, { teamId: v.teamId, memberId: ev.memberId });
        /* 子 agent 的宿主落库时用 agentId 当会话 id (createSession({ sessionId: agentId })) —— 两个都认。
         * agentId 全局去重过 (见 backgroundAgent register 的撞名检查), 不会认错团队。 */
        this.childIndex.set(ev.memberId, { teamId: v.teamId, memberId: ev.memberId });
        return;
      }
      case 'file_write': {
        const m = this.member(v, ev.memberId, ev.at);
        const prev = m.files.get(d.path);
        m.files.set(d.path, { count: (prev?.count ?? 0) + 1, lastAt: ev.at });
        m.lastActivityAt = ev.at;
        if (m.status === 'stalled') m.status = 'running';
        return;
      }
      case 'check_run': {
        const m = this.member(v, ev.memberId, ev.at);
        m.lastCheck = { command: d.command, ok: !!d.ok, tail: d.tail ?? '', at: ev.at };
        m.checkCount += 1;
        m.lastActivityAt = ev.at;
        if (m.status === 'stalled') m.status = 'running';
        return;
      }
      case 'member_done': {
        const m = this.member(v, ev.memberId, ev.at);
        m.status = d.status;
        m.pauseReason = d.status === 'paused' ? d.pauseReason : undefined;
        if (d.status === 'failed') {
          const r = pauseReasonOf(typeof d.claim === 'string' ? d.claim : '');
          if (r) { m.status = 'paused'; m.pauseReason = r; }
        }
        m.endedAt = ev.at;
        m.claim = d.claim;
        if (typeof d.steps === 'number' && d.steps > m.steps) m.steps = d.steps;
        if (d.tokens && typeof d.tokens === 'object') {
          const t = d.tokens as { input?: number; output?: number; cacheRead?: number };
          m.tokens = {
            input: Math.max(m.tokens.input, t.input ?? 0),
            output: Math.max(m.tokens.output, t.output ?? 0),
            cacheRead: Math.max(m.tokens.cacheRead, t.cacheRead ?? 0),
          };
        }
        return;
      }
      case 'member_resume': {
        /* 不算动静 (不碰 lastActivityAt / status): 只是记下次怎么接 */
        const m = v.members.get(ev.memberId);
        if (m && typeof d.executorId === 'string') {
          m.external = {
            executorId: d.executorId, workDir: d.workDir, description: String(d.description ?? ''), teamRole: d.teamRole,
            ...(d.resume && typeof d.resume === 'object' ? { resume: d.resume } : {}),
          };
        }
        return;
      }
      case 'stall': {
        const m = this.member(v, ev.memberId, ev.at);
        if (m.status === 'running') m.status = 'stalled';
        return;
      }
      case 'member_interrupted': {
        const m = this.member(v, ev.memberId, ev.at);
        if (m.status === 'running' || m.status === 'stalled' || m.status === 'interrupted') {
          m.status = 'interrupted';
          m.endedAt = m.lastActivityAt;
        }
        m.interruptNoted = true;
        return;
      }
      case 'queued':
        v.queued.set(String(d.key), { description: String(d.description ?? ''), role: d.role, at: ev.at });
        return;
      case 'dequeued':
        v.queued.delete(String(d.key));
        return;
      case 'alive': {
        /* 只更新已有的 (报平安不该凭空造出成员), 不算动静 —— 卡没卡住照旧看工具调用 */
        for (const id of Array.isArray(d.members) ? d.members : []) {
          const m = v.members.get(String(id));
          if (m) m.aliveAt = ev.at;
        }
        for (const key of Array.isArray(d.queued) ? d.queued : []) {
          const q = v.queued.get(String(key));
          if (q) q.aliveAt = ev.at;
        }
        return;
      }
    }
  }
}

/* ─────────────────────────── 单例 ─────────────────────────── */

let ledger: TeamLedger | null = null;

export function getTeamLedger(): TeamLedger {
  if (!ledger) {
    ledger = new TeamLedger(new SqliteTeamEventSink(() => {
      /* 拿不到库 (没初始化的宿主 / 测试) 就只在内存里记 —— 账本不能让主流程出错 */
      try { return getDatabase().getRawDb() as unknown as RawDb; } catch { return null; }
    }));
  }
  return ledger;
}

/** 测试换成内存账本 */
export function setTeamLedgerForTest(next: TeamLedger | null): void {
  ledger = next;
}
