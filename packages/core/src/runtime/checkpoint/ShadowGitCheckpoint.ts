
import simpleGit, { SimpleGit, StatusResult } from 'simple-git';
import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import * as os from 'os';
import { cliLogger } from '@mevrel/kernel/platform/cliLogger.js';
import { onAgentWrite, type AgentWrite } from './agentWriteLedger.js';
import { NEOX_HOME_DIRNAME } from '@mevrel/kernel/platform/neoxHome.js';
import { assessCheckpointWorkspace, describeUnsafeWorkspace } from './workspaceGuard.js';

import {
  ChangeType,
  FileChange,
  ChangeStats,
  CheckpointMeta,
  CheckpointListItem,
  ShadowGitConfig,
  DEFAULT_SHADOW_GIT_CONFIG,
  FileDiff,
  CheckpointDiff,
  CommitFileChange,
  RollbackFileOptions,
  RollbackFileResult,
  FileUnchangedResult,
  BINARY_EXTENSIONS,
} from './types.js';

/** 事件回调类型 */
type ChangeCallback = (change: FileChange) => void;

/** agent 第一次动一个路径之前, 它的原样 */
interface PreImage {
  existed: boolean;
  /** existed 时: 原内容的 blob */
  blob?: string;
  mode?: '100644' | '100755';
  /** 原文件超过单文件上限 / 不是普通文件 —— 这个路径不进快照 */
  untrackable?: boolean;
}

/** 摘下来等收尾提交的一轮 —— 对外不透明 */
export type CheckpointTurn = { readonly sessionId: string };

/** 一个会话正在跑的这一轮 */
interface TurnState {
  sessionId: string;
  messageIndex: number;
  /** 起跑时的 HEAD */
  beforeId: string | null;
  /** 工作区相对路径 (POSIX) → 原样 */
  files: Map<string, PreImage>;
  /** 正在存原样的路径 —— 同一文件并发登记时只存一次 */
  capturing: Map<string, Promise<void>>;
}

function sanitizeWorkspaceName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32) || 'workspace';
}

/** 某个工作区的快照仓库位置 (~/.neox/checkpoints/<名>-<hash>.git) —— 只读工具 (从快照恢复单个文件) 也要算同一个 */
export function shadowGitDirFor(workspacePath: string): string {
  const normalized = path.resolve(workspacePath);
  return path.join(
    os.homedir(), NEOX_HOME_DIRNAME, 'checkpoints',
    `${sanitizeWorkspaceName(path.basename(normalized))}-${hashWorkspacePath(normalized)}.git`,
  );
}

function hashWorkspacePath(workspacePath: string): string {
  let hash = 0;
  for (let i = 0; i < workspacePath.length; i++) {
    const char = workspacePath.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash |= 0;
  }
  return Math.abs(hash).toString(16).substring(0, 10);
}

export class ShadowGitCheckpoint {
  private workspacePath: string;
  private shadowDir: string;          // 兼容字段：workspace/.cdundo（仅 legacy 清理）
  private shadowGitDir: string;       // 私有 Git 仓库：~/.neox/checkpoints/<workspace>.git
  private git: SimpleGit;
  /** sessionId → 这一轮。多个会话可以同时在同一个工作区里跑, 各记各的 */
  private turns = new Map<string, TurnState>();
  private unsubscribeWrites: (() => void) | null = null;
  private config: ShadowGitConfig;
  private changeCallbacks: Set<ChangeCallback> = new Set();
  private initialized = false;
  /** 非空 = 这个工作区被守卫拒绝/仓库超限, 所有入口一律 no-op (见 workspaceGuard.ts) */
  private blockedReason: string | null = null;

  private maintenanceTimer: NodeJS.Timeout | null = null;

  // Git 操作锁：防止并发的 git 操作导致 index.lock 冲突
  private gitOperationLock: Promise<any> = Promise.resolve();
  private readonly GIT_RETRY_ATTEMPTS = 3;
  private readonly GIT_RETRY_DELAY_MS = 500;

  constructor(config: Partial<ShadowGitConfig> = {}) {
    this.config = { ...DEFAULT_SHADOW_GIT_CONFIG, ...config };
    this.workspacePath = '';
    this.shadowDir = '';
    this.shadowGitDir = '';
    this.git = simpleGit();
  }

  /**
   * 初始化 Shadow Git 系统
   *
   * 优化: 不再维护 mirror 副本。git-dir 在 .cdundo/.git，work-tree 直接指向 workspace。
   * 所有文件内容由 Git objects 存储，checkpoint/rollback 通过 git 原生操作完成，零拷贝。
   */
  async init(workspacePath: string): Promise<void> {
    const normalizedWorkspace = path.resolve(workspacePath);
    if (this.initialized && this.workspacePath === normalizedWorkspace) {
      cliLogger.debug('CHECKPOINT', 'Already initialized for: ' + workspacePath);
      return;
    }

    const assessment = assessCheckpointWorkspace(normalizedWorkspace);
    if (assessment.unsafe) {
      this.blockedReason = describeUnsafeWorkspace(assessment);
      this.initialized = false;
      cliLogger.warn(
        'CHECKPOINT',
        `文件快照已在该工作区停用: ${this.blockedReason}。` +
          ' 快照会跟踪整个目录树, 在这里开启会吃掉大量磁盘。请把项目放在普通目录下再使用。',
      );
      return;
    }

    this.workspacePath = normalizedWorkspace;
    this.shadowDir = path.join(normalizedWorkspace, '.cdundo');

    await fs.mkdir(path.join(os.homedir(), NEOX_HOME_DIRNAME, 'checkpoints'), { recursive: true });
    this.shadowGitDir = shadowGitDirFor(normalizedWorkspace);

    cliLogger.debug('CHECKPOINT', `Initializing private checkpoint repo: ${this.shadowGitDir}`);

    // 初始化私有 git 仓库，work-tree 指向 workspace（0 拷贝）
    const gitExists = fsSync.existsSync(this.shadowGitDir);

    // 配置 simple-git: --git-dir=~/.neox/checkpoints/*.git --work-tree=workspace
    this.git = simpleGit({
      baseDir: normalizedWorkspace,
      config: [
        `core.worktree=${normalizedWorkspace}`,
      ],
    }).env('GIT_DIR', this.shadowGitDir).env('GIT_WORK_TREE', normalizedWorkspace);

    if (!gitExists) {
      // 创建 bare 仓库并绑定工作树
      await fs.mkdir(path.dirname(this.shadowGitDir), { recursive: true });
      await simpleGit().raw(['init', '--bare', this.shadowGitDir]);
      const cfgGit = simpleGit({ baseDir: normalizedWorkspace })
        .env('GIT_DIR', this.shadowGitDir)
        .env('GIT_WORK_TREE', normalizedWorkspace);
      await cfgGit.addConfig('core.worktree', normalizedWorkspace);
      await cfgGit.addConfig('core.bare', 'false');
      await cfgGit.addConfig('user.email', 'checkpoint@neox.local');
      await cfgGit.addConfig('user.name', 'Mevrel Checkpoint');
      cliLogger.debug('CHECKPOINT', 'Created new private checkpoint repository (work-tree mode)');
    } else {
      cliLogger.debug('CHECKPOINT', 'Using existing private checkpoint repository');
    }

    const shadowCfg = simpleGit({ baseDir: normalizedWorkspace })
      .env('GIT_DIR', this.shadowGitDir)
      .env('GIT_WORK_TREE', normalizedWorkspace);
    const shadowConfigEntries: Array<[string, string]> = [
      ['core.autocrlf', 'false'],
      ['core.fscache', 'true'],
      ['core.preloadindex', 'true'],
      ['core.untrackedCache', 'true'],
      ['feature.manyFiles', 'true'],
    ];
    for (const [key, value] of shadowConfigEntries) {
      try {
        await shadowCfg.addConfig(key, value);
      } catch (error) {
        /* 单条写不进去 (老 git / 只读) 绝不能连累整条 checkpoint 链 */
        cliLogger.debug('CHECKPOINT', `shadow git config ${key} failed: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    /* exclude 规则每个仓库都重写一遍 —— 里面含 Windows 保留设备名 (nul/con/aux/prn)。
     * 缺了它, 工作区里一个叫 nul 的文件 (shell 里 `> nul` 误写出来的) 就能让
     * `git add -A` 整条 exit 128 → stage 不到任何东西 → 本轮 checkpoint 静默落成空基线。 */
    await this.writeExcludeRules();

    // 4. 仅在首次初始化时创建 initial commit（空 commit 作为基线）
    if (!gitExists) {
      await this.withGitLock(async () => {
        try {
          await this.git.commit('Initial checkpoint', { '--allow-empty': null });
          cliLogger.debug('CHECKPOINT', 'Created initial empty checkpoint');
        } catch (e) {
          cliLogger.debug('CHECKPOINT', 'No initial commit needed');
        }
      });
    }

    this.initialized = true;
    this.unsubscribeWrites?.();
    this.unsubscribeWrites = onAgentWrite((write) => this.handleAgentWrite(write));
    cliLogger.debug('CHECKPOINT', 'Initialization complete');
  }

  /**
   * 写入 exclude 规则到 .cdundo/.git/info/exclude
   * 等价于 .gitignore，但不污染用户项目
   */
  private async writeExcludeRules(): Promise<void> {
    const excludeDir = path.join(this.shadowGitDir, 'info');
    await fs.mkdir(excludeDir, { recursive: true });
    const excludePath = path.join(excludeDir, 'exclude');
    const rules = [
      '# Mevrel checkpoint exclude rules',
      '.cdundo/',
      '.git/',
      /* Neox 自己的数据目录。工作区若在用户主目录 (会被 workspaceGuard 拒绝, 这里是第二道保险),
       * 快照仓库本身就在工作区内部 —— 不排除就会把快照仓库再收进快照, 指数级放大。
       * 精确匹配段名, 不要写成 .neox* : 项目里真有 .neox-im-compare 这种普通目录。 */
      `${NEOX_HOME_DIRNAME}/`,
      '.mevrel/',
      '.mevrel-lite/',
      '.mevrel-open/',
      '.mevrel-work/',
      '.mevrel-vscode/',
      '.neox/',
      '.neox-lite/',
      '.neox-open/',
      '.neox-work/',
      '.neox-vscode/',
      /* Windows 用户配置 / 系统缓存 —— 天天在变, 且与代码改动无关 */
      'AppData/',
      '**/AppData/**',
      'NTUSER.DAT',
      'NTUSER.DAT.*',
      'ntuser.dat',
      'ntuser.dat.*',
      '*.pst',
      '*.ost',
      '*.vhd',
      '*.vhdx',
      '*.vmdk',
      '*.iso',
      'node_modules/',
      'dist/',
      'build/',
      '.next/',
      'target/',
      '.DS_Store',
      '*.swp',
      '*.swo',
      'package-lock.json',
      'yarn.lock',
      'pnpm-lock.yaml',
      'nul', 'NUL',
      'con', 'CON',
      'aux', 'AUX',
      'prn', 'PRN',
      /* 安装包 / 压缩包 / 模型 / 音视频 / 原生库, 见 SNAPSHOT_SKIP_EXTENSIONS */
      ...ShadowGitCheckpoint.SNAPSHOT_SKIP_EXTENSIONS.map((ext) => `*${ext}`),
      // 从 config.ignoredPatterns 追加
      ...this.config.ignoredPatterns,
    ];
    await fs.writeFile(excludePath, rules.join('\n') + '\n');
  }

  async startWatching(sessionId: string, messageIndex: number = 0): Promise<string | null> {
    if (this.blockedReason) {
      cliLogger.debug('CHECKPOINT', `startWatching skipped: ${this.blockedReason}`);
      return null;
    }
    if (!this.initialized) {
      throw new Error('ShadowGitCheckpoint not initialized. Call init() first.');
    }
    const existing = this.turns.get(sessionId);
    if (existing) {
      existing.messageIndex = messageIndex;
      return existing.beforeId;
    }
    const beforeId = await this.readHead();
    this.turns.set(sessionId, {
      sessionId, messageIndex, beforeId, files: new Map(), capturing: new Map(),
    });
    return beforeId;
  }

  /** HEAD 的 hash; 只读, 不拿锁 (跟 gc / 提交并发都安全) */
  private async readHead(): Promise<string | null> {
    try {
      return (await this.git.raw(['rev-parse', '--verify', '-q', 'HEAD'])).trim() || null;
    } catch {
      return null;
    }
  }

  /** 工作区内的绝对路径 → POSIX 相对路径; 工作区外返回 null */
  private toRelativeInWorkspace(absPath: string): string | null {
    const rel = path.relative(this.workspacePath, path.resolve(absPath));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join('/');
  }

  /** agentWriteLedger 的回调: agent 马上要写 / 删 / 改名 absPath */
  private async handleAgentWrite({ sessionId, absPath }: AgentWrite): Promise<void> {
    if (this.blockedReason || !this.initialized) return;
    const rel = this.toRelativeInWorkspace(absPath);
    if (!rel) return;
    /* 拿不到会话 (工具不在 chat 里跑) 时, 工作区里只有一轮在跑才认它, 多轮就不猜 */
    const turn = sessionId
      ? this.turns.get(sessionId)
      : (this.turns.size === 1 ? [...this.turns.values()][0] : undefined);
    if (!turn) return;

    const st = await fs.lstat(absPath).catch(() => null);
    if (st?.isDirectory()) {
      /* 删 / 改名整个目录: 目录下每个文件各存一份原样 */
      for (const file of await this.listFilesUnder(absPath)) {
        const fileRel = this.toRelativeInWorkspace(file);
        if (fileRel) await this.capturePreImage(turn, fileRel, file);
      }
      return;
    }
    await this.capturePreImage(turn, rel, absPath);
  }

  /** 目录下的文件 (跳过不进快照的目录), 最多 MAX_TURN_FILES 个 */
  private async listFilesUnder(dir: string): Promise<string[]> {
    const out: string[] = [];
    const walk = async (d: string): Promise<void> => {
      if (out.length >= ShadowGitCheckpoint.MAX_TURN_FILES) return;
      const entries = await fs.readdir(d, { withFileTypes: true }).catch(() => []);
      for (const e of entries) {
        const abs = path.join(d, e.name);
        const rel = this.toRelativeInWorkspace(abs);
        if (!rel || this.shouldIgnorePath(rel)) continue;
        if (e.isDirectory()) await walk(abs);
        else if (e.isFile()) out.push(abs);
        if (out.length >= ShadowGitCheckpoint.MAX_TURN_FILES) return;
      }
    };
    await walk(dir);
    return out;
  }

  /** 这一轮第一次碰到 rel 时存原样; 之后再碰不变 (原样永远是 agent 动手之前那一刻) */
  private async capturePreImage(turn: TurnState, rel: string, absPath: string): Promise<void> {
    if (turn.files.has(rel)) return;
    const pending = turn.capturing.get(rel);
    if (pending) return pending;
    if (this.shouldIgnorePath(rel)) return;
    const job = (async () => {
      const st = await fs.lstat(absPath).catch(() => null);
      let pre: PreImage;
      if (!st) {
        pre = { existed: false };
      } else if (!st.isFile() || st.size > ShadowGitCheckpoint.MAX_TRACKED_FILE_BYTES) {
        pre = { existed: true, untrackable: true };
      } else {
        try {
          /* hash-object 只写对象, 不碰 index —— 不用拿 git 锁, 不会被 gc / 别的提交挡住 */
          const blob = (await this.git.raw(['hash-object', '-w', '--no-filters', '--', absPath])).trim();
          pre = { existed: true, blob, mode: (st.mode & 0o111) ? '100755' : '100644' };
        } catch (err) {
          cliLogger.warn('CHECKPOINT', `存原样失败, ${rel} 本轮不可撤销: ${(err as Error)?.message ?? err}`);
          pre = { existed: true, untrackable: true };
        }
      }
      turn.files.set(rel, pre);
      const change: FileChange = { type: pre.existed ? 'modify' : 'create', path: rel, timestamp: Date.now() };
      for (const cb of this.changeCallbacks) {
        try { cb(change); } catch (e) { cliLogger.error('CHECKPOINT', 'Callback error', { error: e }); }
      }
    })();
    turn.capturing.set(rel, job);
    try { await job; } finally { turn.capturing.delete(rel); }
  }

  /**
   * 某个会话这一轮起跑时的 HEAD; 不传会话时取工作区里唯一在跑的那一轮
   */
  getBeforeCheckpointId(sessionId?: string): string | null {
    const turn = sessionId
      ? this.turns.get(sessionId)
      : (this.turns.size === 1 ? [...this.turns.values()][0] : undefined);
    return turn?.beforeId ?? null;
  }

  /**
   * 一个会话的这一轮结束 (收尾提交之后 / 中途放弃)。不传会话 = 工作区里所有轮都结束。
   * 没提交的登记一并丢掉 —— 放弃的回合不留快照。
   */
  async stopWatching(sessionId?: string): Promise<void> {
    if (sessionId) this.turns.delete(sessionId);
    else this.turns.clear();
  }

  /** index 相对 HEAD 有没有东西可提交。只比 index 和 HEAD 的树, 不扫工作区 ——
   *  `git status` 要 stat 整个工作树 + 枚举未跟踪文件, 大仓库 / Windows 上一次几十秒。 */
  private async hasStagedChanges(): Promise<boolean> {
    const out = await this.git.raw(['diff', '--cached', '--name-only']);
    return out.trim().length > 0;
  }


  /**
   * 格式化文件大小
   */
  private formatFileSize(bytes: number): string {
    if (bytes < 1024) return `${bytes}B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
  }

  /* ── 快照体积硬约束 ─────────────────────────────────────────────────────── */
  static readonly SNAPSHOT_SKIP_EXTENSIONS: readonly string[] = [
    /* 安装包 / 应用包 */
    '.dmg', '.pkg', '.msi', '.exe', '.appimage', '.deb', '.rpm',
    '.apk', '.aab', '.apks', '.xapk', '.ipa', '.jar', '.aar', '.dex',
    /* 压缩包 */
    '.zip', '.7z', '.rar', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.zst',
    /* 模型权重 */
    '.bin', '.gguf', '.ggml', '.safetensors', '.pt', '.pth', '.ckpt', '.onnx', '.tflite', '.h5', '.pb', '.mlmodel',
    /* 音视频 */
    '.mp4', '.mov', '.mkv', '.avi', '.webm', '.wav', '.mp3', '.flac', '.m4a', '.aac',
    /* 原生库 */
    '.so', '.dylib', '.dll',
  ];

  /** 单个文件超过这个大小一律不进快照 (数据集 / 大日志 / 其他没列出类型的大文件) */
  private static readonly MAX_TRACKED_FILE_BYTES = 5 * 1024 * 1024;
  /** 单轮 checkpoint 最多提交这么多文件 (删整个目录这类操作的护栏) */
  private static readonly MAX_TURN_FILES = 2_000;
  /** git 参数分批, 避免 Windows 命令行超长 */
  private static readonly ADD_BATCH = 300;

  /** 文件此刻能不能进快照: 不存在 / 普通文件且不超上限 / 不能 (太大、变成了目录或链接) */
  private async diskState(rel: string): Promise<'absent' | 'ok' | 'untrackable'> {
    const st = await fs.lstat(path.join(this.workspacePath, rel)).catch(() => null);
    if (!st) return 'absent';
    if (!st.isFile() || st.size > ShadowGitCheckpoint.MAX_TRACKED_FILE_BYTES) return 'untrackable';
    return 'ok';
  }

  /** 把这些路径的磁盘现状写进 index: 在的 add, 不在的移出。调用前必须已持有 git 锁 */
  private async stageCurrentUnlocked(rels: string[]): Promise<void> {
    const present: string[] = [];
    const absent: string[] = [];
    for (const rel of rels) {
      const state = await this.diskState(rel);
      if (state === 'ok') present.push(rel);
      else if (state === 'absent') absent.push(rel);
    }
    /* -f: 路径是显式登记过的, 不让 info/exclude 再拦一次 (被拦会让整批 add 失败) */
    for (let i = 0; i < present.length; i += ShadowGitCheckpoint.ADD_BATCH) {
      await this.git.raw(['add', '-f', '--', ...present.slice(i, i + ShadowGitCheckpoint.ADD_BATCH)]);
    }
    for (let i = 0; i < absent.length; i += ShadowGitCheckpoint.ADD_BATCH) {
      await this.git.raw(['rm', '--cached', '--ignore-unmatch', '-q', '--', ...absent.slice(i, i + ShadowGitCheckpoint.ADD_BATCH)]);
    }
  }

  /** 把原样写进 index (不碰磁盘)。调用前必须已持有 git 锁 */
  private async stagePreImageUnlocked(rel: string, pre: PreImage): Promise<void> {
    if (pre.existed && pre.blob) {
      await this.git.raw(['update-index', '--add', '--cacheinfo', `${pre.mode ?? '100644'},${pre.blob},${rel}`]);
    } else {
      await this.git.raw(['update-index', '--force-remove', '--', rel]);
    }
  }

  /**
   * 检查路径是否应该忽略（用于 handleChange 的二次过滤）
   */
  private shouldIgnorePath(relativePath: string): boolean {
    if (relativePath.startsWith('.cdundo') || relativePath.includes('/.cdundo/')) return true;
    /* Neox 自己的数据目录 —— 含 checkpoint 仓库自身 (防自吞) */
    const segments = relativePath.split(/[\\/]/);
    if (segments.includes(NEOX_HOME_DIRNAME)) return true;
    if (segments.some(segment => /^\.(?:neox|mevrel)(?:-lite|-open|-work|-vscode)?$/.test(segment))) return true;
    if (segments.includes('AppData')) return true;
    if (segments[0]?.toUpperCase() === 'NTUSER.DAT' || segments[0]?.toLowerCase().startsWith('ntuser.dat')) return true;
    if (relativePath.includes('node_modules/') || relativePath.startsWith('node_modules')) return true;
    if (relativePath.startsWith('.git') || relativePath.includes('/.git/')) return true;
    if (relativePath.startsWith('dist/') || relativePath.includes('/dist/')) return true;
    if (relativePath.startsWith('build/') || relativePath.includes('/build/')) return true;
    if (relativePath.startsWith('out/') || relativePath.includes('/out/')) return true;
    if (relativePath.startsWith('coverage/') || relativePath.includes('/coverage/')) return true;
    if (relativePath.startsWith('target/') || relativePath.includes('/target/')) return true;
    if (relativePath.startsWith('reverse/') || relativePath.includes('/<third-party-tree>/')) return true;
    if (relativePath.startsWith('.idea/') || relativePath.includes('/.idea/')) return true;
    if (relativePath.startsWith('.gradle/') || relativePath.includes('/.gradle/')) return true;
    if (relativePath.startsWith('.next/') || relativePath.includes('/.next/')) return true;
    if (relativePath.includes('.DS_Store')) return true;
    if (relativePath.endsWith('.swp') || relativePath.endsWith('.swo')) return true;
    if (relativePath.endsWith('package-lock.json')) return true;
    if (relativePath.endsWith('yarn.lock')) return true;
    if (relativePath.endsWith('pnpm-lock.yaml')) return true;
    if (ShadowGitCheckpoint.SNAPSHOT_SKIP_EXTENSIONS.includes(path.extname(relativePath).toLowerCase())) return true;

    for (const pattern of this.config.ignoredPatterns) {
      const regexPattern = pattern
        .replace(/\*\*/g, '<<<GLOBSTAR>>>')
        .replace(/\*/g, '[^/]*')
        .replace(/<<<GLOBSTAR>>>/g, '.*')
        .replace(/\?/g, '.');

      if (new RegExp(`^${regexPattern}$`).test(relativePath)) {
        return true;
      }
    }

    return false;
  }

  /**
   * 把登记过的改动落成快照。sessionId 给了 = 只收这个会话这一轮的; 不给 = 工作区里所有在跑的轮。
   *
   * 落两个提交:
   *   ①「User changes before message」—— 这些路径在 agent 动手前的原样 (只在跟 HEAD 不同时才落,
   *      比如用户在两轮之间手改过);
   *   ②「<label>」—— 这些路径现在的样子。
   * ② 对 ① 的 diff 就是 agent 这一轮干的事, 回滚退到 ① 就是退回 agent 动手之前。
   * 没登记过任何路径 (纯聊天 / 只读 / 只跑了命令) → 一条 git 都不跑。
   */
  async createCheckpoint(label: string, sessionId?: string): Promise<CheckpointMeta> {
    const targets = sessionId
      ? [this.turns.get(sessionId)].filter((t): t is TurnState => !!t)
      : [...this.turns.values()];
    return this.commitTurns(targets, label, sessionId);
  }

  /**
   * 回合收尾用: **同步**把这个会话的这一轮摘下来, 之后的登记进新的一轮。
   * 收尾提交在后台跑 (可能排在 git 锁后面), 下一轮起跑不用等它, 两轮的登记也不会串。
   */
  detachTurn(sessionId: string): CheckpointTurn | undefined {
    const turn = this.turns.get(sessionId);
    this.turns.delete(sessionId);
    return turn;
  }

  /** 把 detachTurn 摘下来的那一轮落成快照 */
  async commitDetachedTurn(turn: CheckpointTurn, label: string): Promise<CheckpointMeta> {
    return this.commitTurns([turn as TurnState], label, (turn as TurnState).sessionId);
  }

  private async commitTurns(targets: TurnState[], label: string, sessionId?: string): Promise<CheckpointMeta> {
    const sessionForMeta = sessionId ?? (targets.length === 1 ? targets[0]!.sessionId : '');
    const indexForMeta = targets[0]?.messageIndex ?? 0;
    if (this.blockedReason) {
      cliLogger.debug('CHECKPOINT', `createCheckpoint skipped: ${this.blockedReason}`);
      /* 仓库此时可能根本没建 (守卫在 init 里提前 return) —— 不能去读 HEAD,
       * 那会在进程 cwd 上跑 git log, 读到用户自己的仓库。 */
      return this.emptyMeta('no-changes', label, sessionForMeta, indexForMeta);
    }
    if (!this.initialized) {
      throw new Error('ShadowGitCheckpoint not initialized');
    }

    /* 还在存原样的先等它落定 */
    await Promise.all(targets.flatMap((t) => [...t.capturing.values()]));
    const files = new Map<string, PreImage>();
    for (const t of targets) {
      for (const [rel, pre] of t.files) if (!files.has(rel)) files.set(rel, pre);
    }
    if (files.size === 0) {
      return this.emptyMeta((await this.readHead()) || 'no-changes', label, sessionForMeta, indexForMeta);
    }

    return await this.withGitLock(async () => {
      /* 原样或现状任何一头进不了快照 (太大 / 不是普通文件) → 这个路径整个不记, 不留半截 */
      const eligible: Array<[string, PreImage]> = [];
      let skipped = 0;
      for (const [rel, pre] of files) {
        if (pre.untrackable || (await this.diskState(rel)) === 'untrackable') { skipped++; continue; }
        eligible.push([rel, pre]);
      }
      if (skipped > 0) cliLogger.info('CHECKPOINT', `本轮 ${skipped} 个文件太大或不是普通文件, 不进快照`);
      if (eligible.length > ShadowGitCheckpoint.MAX_TURN_FILES) {
        cliLogger.warn('CHECKPOINT',
          `turn touched ${eligible.length} files, only the first ${ShadowGitCheckpoint.MAX_TURN_FILES} are snapshotted`);
        eligible.length = ShadowGitCheckpoint.MAX_TURN_FILES;
      }
      for (const t of targets) t.files.clear();
      if (eligible.length === 0) {
        return this.emptyMeta((await this.readHead()) || 'no-changes', label, sessionForMeta, indexForMeta);
      }

      /* ① 原样 */
      for (const [rel, pre] of eligible) await this.stagePreImageUnlocked(rel, pre);
      if (await this.hasStagedChanges()) {
        await this.git.commit(this.formatCommitMessage('User changes before message', {
          created: 0, modified: eligible.length, deleted: 0, directories: 0, total: eligible.length,
        }, sessionForMeta, indexForMeta));
      }

      /* ② 现状 */
      const rels = eligible.map(([rel]) => rel);
      await this.stageCurrentUnlocked(rels);
      if (!(await this.hasStagedChanges())) {
        /* 改了又改回去 */
        return this.emptyMeta((await this.readHead()) || 'no-changes', label, sessionForMeta, indexForMeta);
      }

      const changes: FileChange[] = [];
      const stats: ChangeStats = { created: 0, modified: 0, deleted: 0, directories: 0, total: 0 };
      for (const [rel, pre] of eligible) {
        const now = await this.diskState(rel);
        const type: ChangeType = !pre.existed ? 'create' : now === 'absent' ? 'delete' : 'modify';
        if (!pre.existed && now === 'absent') continue;   // 建了又删
        changes.push({ type, path: rel, timestamp: Date.now() });
        if (type === 'create') stats.created++;
        else if (type === 'delete') stats.deleted++;
        else stats.modified++;
      }
      stats.total = stats.created + stats.modified + stats.deleted;

      const result = await this.git.commit(this.formatCommitMessage(label, stats, sessionForMeta, indexForMeta));
      cliLogger.debug('CHECKPOINT', `Checkpoint created: ${result.commit} (${stats.total} changes)`);
      this.scheduleMaintenance();
      return {
        id: result.commit,
        label,
        timestamp: Date.now(),
        sessionId: sessionForMeta,
        messageIndex: indexForMeta,
        changes,
        stats,
      };
    });
  }

  private emptyMeta(id: string, label: string, sessionId: string, messageIndex: number): CheckpointMeta {
    return {
      id,
      label,
      timestamp: Date.now(),
      sessionId,
      messageIndex,
      changes: [],
      stats: { created: 0, modified: 0, deleted: 0, directories: 0, total: 0 },
    };
  }

  /* 清理过期 checkpoint (量仓库体积 / gc / 超 50 条时 filter-branch 截历史) 以前跟在每次提交后面
   * 同步跑 —— 满 50 条后每轮都要 filter-branch --all + gc, 大仓库几十秒。它是后台维护,
   * 放到空闲时: 提交后 30 秒且没有回合在跑才做, 有回合在跑就往后推。 */
  private scheduleMaintenance(): void {
    if (this.maintenanceTimer) clearTimeout(this.maintenanceTimer);
    this.maintenanceTimer = setTimeout(() => {
      this.maintenanceTimer = null;
      if (this.turns.size > 0) {
        this.scheduleMaintenance();
        return;
      }
      void this.withGitLock(() => this.cleanupOldCheckpoints()).catch(() => {});
    }, 30_000);
    this.maintenanceTimer.unref?.();
  }

  // 保存回滚前的 checkpoint ID（用于 reapply）
  private lastRollbackFromId: string | null = null;

  getLastRollbackFromId(): string | null {
    return this.lastRollbackFromId;
  }

  /**
   * 回滚到指定 Checkpoint
   * @returns 包含 reapplyCheckpointId 用于重新应用
   */
  async rollbackTo(checkpointId: string): Promise<{ success: boolean; restored: string[]; errors: string[]; reapplyCheckpointId?: string }> {
    if (this.blockedReason) {
      return { success: false, restored: [], errors: [this.blockedReason] };
    }
    if (!this.initialized) {
      throw new Error('ShadowGitCheckpoint not initialized');
    }

    cliLogger.debug('CHECKPOINT', 'Rolling back to checkpoint: ' + checkpointId);

    const restored: string[] = [];
    const errors: string[] = [];

    let reapplyCheckpointId: string | undefined;

    try {
      await this.withGitLock(async () => {
        const changed = (await this.git.raw(['diff', '--name-only', '-z', '--no-renames', checkpointId, 'HEAD']))
          .split('\0').filter(Boolean);

        /* 每个路径退回「目标之后 agent 第一次动它之前」的样子。不能直接取目标快照里的版本:
         * 目标快照只有之前提交过的内容, 用户手写、从没被 agent 碰过的文件不在里面 ——
         * 它的原样记在 agent 第一次动它那一轮的「User changes before message」提交里。 */
        const plan: Array<{ rel: string; source: string | null }> = [];
        for (const rel of changed) {
          const first = (await this.git.raw(['log', '--reverse', '--format=%H%x09%s', `${checkpointId}..HEAD`, '--', rel]))
            .split('\n').find(Boolean);
          const [hash, subject] = (first ?? '').split('\t');
          const src = !hash ? checkpointId : subject === 'User changes before message' ? hash : `${hash}^`;
          let exists = true;
          try { await this.git.raw(['cat-file', '-e', `${src}:${rel}`]); } catch { exists = false; }
          plan.push({ rel, source: exists ? src : null });
          restored.push(exists ? `restored: ${rel}` : `deleted: ${rel}`);
        }

        /* 先把这些路径的现状落一个提交, 保证 reapply 能回到回滚之前 */
        await this.stageCurrentUnlocked(changed);
        if (await this.hasStagedChanges()) {
          await this.git.commit('Changes before rollback (for reapply)');
        }
        reapplyCheckpointId = (await this.readHead()) ?? undefined;
        this.lastRollbackFromId = reapplyCheckpointId || null;

        for (const p of plan) {
          try {
            if (p.source) await this.git.raw(['checkout', p.source, '--', p.rel]);
            else await fs.rm(path.join(this.workspacePath, p.rel), { force: true });
          } catch (err) {
            errors.push(`${p.rel}: ${(err as Error)?.message ?? err}`);
          }
        }
        /* HEAD 和 index 挪回目标 (不碰工作区, 不 refresh 整个 index) */
        await this.git.raw(['read-tree', checkpointId]);
        await this.git.raw(['update-ref', 'HEAD', checkpointId]);

        /* 还原过的路径, 正在跑的轮里那份原样已经不对了 */
        for (const t of this.turns.values()) {
          for (const rel of changed) t.files.delete(rel);
        }
        cliLogger.debug('CHECKPOINT', `Rollback complete: ${restored.length} restored, ${errors.length} errors`);
      });

      return { success: errors.length === 0, restored, errors, reapplyCheckpointId };
    } catch (error) {
      cliLogger.error('CHECKPOINT', 'Rollback failed', { error });
      return { success: false, restored, errors: [String(error)], reapplyCheckpointId };
    }
  }

  private toWorkspaceRelative(
    rawPath: string,
  ): { ok: true; relative: string; absolute: string } | { ok: false; error: string } {
    const raw = String(rawPath || '').trim();
    if (!raw) return { ok: false, error: 'Empty file path' };
    const absolute = path.resolve(this.workspacePath, raw);
    const relative = path.relative(this.workspacePath, absolute);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      return { ok: false, error: `File is outside the workspace: ${raw}` };
    }
    /* git 参数一律用 POSIX 分隔符, Windows 下 path.relative 会给反斜杠 */
    return { ok: true, relative: relative.split(path.sep).join('/'), absolute };
  }

  /**
   * 回滚单个文件到消息开始前的状态（使用 beforeCheckpointId）
   *
   * 统一使用 shadow git 方案，与整体回滚保持一致：
   * - 使用 beforeCheckpointId 作为回滚目标
   * - 通过 git checkout 恢复文件
   * - 确保单文件回滚与整体状态联动
   *
   * @param filePath 相对于工作区的文件路径
   * @returns 回滚结果
   */
  async rollbackSingleFile(
    rawPath: string,
    options: RollbackFileOptions = {},
  ): Promise<RollbackFileResult> {
    if (this.blockedReason) {
      return { success: false, error: this.blockedReason };
    }
    if (!this.initialized) {
      return { success: false, error: 'ShadowGitCheckpoint not initialized' };
    }

    const norm = this.toWorkspaceRelative(rawPath);
    if (!norm.ok) return { success: false, error: norm.error };
    const filePath = norm.relative;

    cliLogger.debug('CHECKPOINT', 'Rolling back single file: ' + filePath);

    const workspaceFilePath = path.join(this.workspacePath, filePath);

    try {
      return await this.withGitLock(async () => {
        /* 这一轮还在跑、agent 已经写过它 → 直接退回登记时存的原样 (还没落快照提交) */
        if (!options.guardCommit) {
          const live = [...this.turns.values()].find((t) => t.files.has(filePath));
          const pre = live?.files.get(filePath);
          if (pre && !pre.untrackable) {
            if (!pre.existed) {
              await fs.rm(workspaceFilePath, { force: true });
              await this.git.raw(['rm', '--cached', '--ignore-unmatch', '-q', '--', filePath]);
            } else {
              await this.stagePreImageUnlocked(filePath, pre);
              await this.git.raw(['checkout-index', '-f', '--', filePath]);
            }
            return { success: true };
          }
        }
        let base: { ok: true; commit: string } | { ok: false; error: string };
        if (options.guardCommit) {
          if (!options.force) {
            const guard = await this.compareFileWithCommitUnlocked(
              options.guardCommit, filePath, workspaceFilePath,
            );
            if (!guard.unchanged) {
              return { success: false, skipped: true, reason: guard.reason, error: guard.error };
            }
          }
          /* 基准用调用方指定的那一轮的父提交, 不能走 resolveRevertBase:
           * 用户在两轮之间的手改会在下一轮开头被记成 'User changes before message' 基线提交,
           * 「最后一次碰到这个文件的提交」就变成那条基线 —— 退回它的父提交等于把用户的手改也撤了。 */
          const parent = await this.parentOfUnlocked(options.guardCommit);
          base = parent
            ? { ok: true, commit: parent }
            : { ok: false, error: `Commit ${options.guardCommit.slice(0, 8)} has no parent` };
        } else {
          base = await this.resolveRevertBase(filePath);
        }
        if (!base.ok) return { success: false, error: base.error };

        /* 文件在 base 里存在吗? 不存在 = 这个文件是 AI 新建的 → 删掉它。 */
        let existsInBase = true;
        try {
          await this.git.raw(['cat-file', '-e', `${base.commit}:${filePath}`]);
        } catch {
          existsInBase = false;
        }

        if (!existsInBase) {
          cliLogger.debug('CHECKPOINT', `File was created by AI, deleting: ${filePath}`);
          try {
            await fs.unlink(workspaceFilePath);
          } catch (deleteError: any) {
            if (deleteError?.code !== 'ENOENT') {
              return { success: false, error: `Failed to delete file: ${deleteError}` };
            }
          }
          /* index 里也要抹掉, 否则下一个 checkpoint 会把"已删除"当成新改动重新记一遍 */
          try {
            await this.git.raw(['rm', '--cached', '--ignore-unmatch', '--', filePath]);
          } catch { /* index 里本来就没有 */ }
          return { success: true };
        }

        cliLogger.debug('CHECKPOINT', `Restoring ${filePath} from ${base.commit.slice(0, 8)}`);
        try {
          await this.git.checkout([base.commit, '--', filePath]);
          return { success: true };
        } catch (restoreError) {
          return { success: false, error: `Failed to restore file: ${restoreError}` };
        }
      });
    } catch (error) {
      cliLogger.error('CHECKPOINT', 'Failed to rollback single file', { error });
      return { success: false, error: String(error) };
    }
  }

  private async resolveRevertBase(
    filePath: string,
  ): Promise<{ ok: true; commit: string } | { ok: false; error: string }> {
    let lastTouch = '';
    try {
      /* 跳过「User changes before message」: 那是原样提交, 不是 agent 的改动 */
      lastTouch = (await this.git.raw([
        'log', '-1', '--format=%H', '--invert-grep', '--grep=^User changes before message', '--', filePath,
      ])).trim();
    } catch (err) {
      return { ok: false, error: `git log failed: ${err}` };
    }
    if (!lastTouch) {
      return { ok: false, error: 'This file has no recorded AI change to revert.' };
    }
    try {
      const parent = (await this.git.raw(['rev-parse', '--verify', `${lastTouch}^`])).trim();
      if (parent) return { ok: true, commit: parent };
    } catch {
      /* 没有父提交 = 这个文件从仓库初始化起就没被 AI 动过 */
    }
    return { ok: false, error: 'This file has no recorded AI change to revert.' };
  }

  /**
   * 重新应用单个文件（从当前 HEAD 恢复）
   * @param filePath 相对于工作区的文件路径
   * @returns 重新应用结果
   */
  async reapplySingleFile(rawPath: string): Promise<{ success: boolean; error?: string }> {
    if (this.blockedReason) {
      return { success: false, error: this.blockedReason };
    }
    if (!this.initialized) {
      return { success: false, error: 'ShadowGitCheckpoint not initialized' };
    }

    const norm = this.toWorkspaceRelative(rawPath);
    if (!norm.ok) return { success: false, error: norm.error };
    const filePath = norm.relative;

    cliLogger.debug('CHECKPOINT', 'Reapplying single file: ' + filePath);

    try {
      return await this.withGitLock(async () => {
        // 从 HEAD（当前最新状态）恢复文件
        try {
          await this.git.checkout(['HEAD', '--', filePath]);

          cliLogger.debug('CHECKPOINT', 'Successfully reapplied file: ' + filePath);
          return { success: true };
        } catch (checkoutError) {
          // 文件在 HEAD 时不存在
          return { success: false, error: `File not found in HEAD: ${checkoutError}` };
        }
      });
    } catch (error) {
      cliLogger.error('CHECKPOINT', 'Failed to reapply single file', { error });
      return { success: false, error: String(error) };
    }
  }

  /**
   * 获取 Checkpoint 列表
   * @param limit 最大返回数量
   * @param sessionId 可选，按 sessionId 过滤
   */
  async getCheckpoints(limit: number = 50, sessionId?: string): Promise<CheckpointListItem[]> {
    if (this.blockedReason || !this.initialized) return [];

    try {
      // 如果需要按 session 过滤，获取更多记录再过滤
      const fetchLimit = sessionId ? limit * 3 : limit;
      const log = await this.git.log({ maxCount: fetchLimit });

      let checkpoints = log.all.map((commit) => {
        const fullMessage = [commit.message, commit.body].filter(Boolean).join('\n');
        const parsed = this.parseCommitMessage(fullMessage);
        return {
          id: commit.hash,
          label: parsed.label,
          timestamp: new Date(commit.date).getTime(),
          sessionId: parsed.sessionId,
          messageIndex: parsed.messageIndex,
          stats: parsed.stats,
        };
      });

      // 按 sessionId 过滤
      if (sessionId) {
        checkpoints = checkpoints.filter(cp => cp.sessionId === sessionId);
      }

      // 限制返回数量
      return checkpoints.slice(0, limit);
    } catch (error) {
      cliLogger.error('CHECKPOINT', 'Failed to get checkpoints', { error });
      return [];
    }
  }

  /**
   * 获取两个 checkpoint 之间的 diff
   */
  async getDiff(fromCheckpoint: string, toCheckpoint: string = 'HEAD'): Promise<CheckpointDiff> {
    if (!this.initialized) {
      throw new Error('ShadowGitCheckpoint not initialized');
    }

    const diff = await this.git.diff([fromCheckpoint, toCheckpoint, '--stat', '--numstat']);
    const diffSummary = await this.git.diffSummary([fromCheckpoint, toCheckpoint]);

    const files: FileDiff[] = diffSummary.files.map((file) => {
      // 处理不同类型的 diff 结果 (文本文件 vs 二进制文件)
      const textDiffFile = file as { insertions?: number; deletions?: number };
      const isTextFile = typeof textDiffFile.insertions === 'number' || typeof textDiffFile.deletions === 'number';
      return {
        path: file.file,
        status: this.getFileStatus(file),
        additions: isTextFile ? (textDiffFile.insertions ?? 0) : 0,
        deletions: isTextFile ? (textDiffFile.deletions ?? 0) : 0,
        lines: [], // 详细行级 diff 可以按需获取
      };
    });

    return {
      checkpointId: fromCheckpoint,
      files,
      stats: {
        filesChanged: diffSummary.changed,
        additions: diffSummary.insertions,
        deletions: diffSummary.deletions,
      },
    };
  }

  /**
   * 某个 checkpoint commit 相对父提交改了哪些文件 (路径 · A/M/D/R · +N −M)。
   *
   * 这是 /changes 与 /undo 的清单来源。不复用 getDiff: 它用「有增无删 = A」猜状态 ——
   * 一个只在末尾追加几行的**修改**会被报成「新建」, 清单一列就直接骗人。
   * 这里用 git 自己的 --name-status; --numstat 与它带同一个 -M 选项跑, 输出按行一一对应,
   * 所以按下标配对, 不去解析 rename 的 `old => new` 写法。
   *
   * 根提交没有父提交 → 返回空 (没有「相对改前」这个概念)。
   */
  async getCommitFileChanges(commitId: string): Promise<CommitFileChange[]> {
    if (!this.initialized || !commitId || commitId === 'no-changes') return [];
    return this.withGitLock(async () => {
      let nameStatus: string;
      try {
        nameStatus = await this.git.raw(['diff', '--name-status', '-M', `${commitId}^`, commitId]);
      } catch {
        return [];
      }
      const numstat = await this.git
        .raw(['diff', '--numstat', '-M', `${commitId}^`, commitId])
        .catch(() => '');
      const numLines = numstat.split('\n').filter(Boolean);
      const files: CommitFileChange[] = [];

      nameStatus.split('\n').filter(Boolean).forEach((line, index) => {
        const parts = line.split('\t');
        const code = (parts[0] || '').trim();
        /* R100 old new / C100 old new —— 取新路径; 其余 A/M/D/T 都在第二列 */
        const path = (code.startsWith('R') || code.startsWith('C') ? parts[2] : parts[1]) || '';
        if (!path) return;
        const counts = (numLines[index] || '').split('\t');
        const additions = counts[0] && counts[0] !== '-' ? parseInt(counts[0], 10) || 0 : 0;
        const deletions = counts[1] && counts[1] !== '-' ? parseInt(counts[1], 10) || 0 : 0;
        const head = code[0];
        const status: CommitFileChange['status'] =
          head === 'A' ? 'A'
            : head === 'D' ? 'D'
              : head === 'R' ? 'R'
                : head === 'C' ? 'A'
                  : 'M';
        files.push({ path, status, additions, deletions });
      });

      return files;
    });
  }

  async isFileUnchangedSinceCommit(
    commitId: string,
    rawPath: string,
  ): Promise<FileUnchangedResult> {
    if (!this.initialized) {
      return { unchanged: false, reason: 'unknown', error: 'ShadowGitCheckpoint not initialized' };
    }
    const norm = this.toWorkspaceRelative(rawPath);
    if (!norm.ok) return { unchanged: false, reason: 'unknown', error: norm.error };
    try {
      return await this.withGitLock(() =>
        this.compareFileWithCommitUnlocked(commitId, norm.relative, norm.absolute),
      );
    } catch (error) {
      return { unchanged: false, reason: 'unknown', error: String(error) };
    }
  }

  /** 调用前必须已持有 gitOperationLock (withGitLock 里嵌套调用会死锁) */
  private async compareFileWithCommitUnlocked(
    commitId: string,
    relativePath: string,
    absolutePath: string,
  ): Promise<FileUnchangedResult> {
    if (!commitId || commitId === 'no-changes') {
      return { unchanged: false, reason: 'unknown', error: 'Unknown commit' };
    }

    let committedPresent = true;
    try {
      await this.git.raw(['cat-file', '-e', `${commitId}:${relativePath}`]);
    } catch {
      committedPresent = false;
    }

    let diskPresent = true;
    try {
      await fs.access(absolutePath);
    } catch {
      diskPresent = false;
    }

    if (committedPresent !== diskPresent) {
      return { unchanged: false, reason: 'user-modified' };
    }
    if (!committedPresent) return { unchanged: true };

    try {
      const out = await this.git.raw(['diff', '--name-only', '--no-renames', commitId, '--', relativePath]);
      return out.trim() ? { unchanged: false, reason: 'user-modified' } : { unchanged: true };
    } catch (error) {
      return {
        unchanged: false,
        reason: 'unknown',
        error: `git diff failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  /** 调用前必须已持有 gitOperationLock */
  private async parentOfUnlocked(commitId: string): Promise<string | null> {
    try {
      const parent = (await this.git.raw(['rev-parse', '--verify', `${commitId}^`])).trim();
      return parent || null;
    } catch {
      return null;
    }
  }

  /**
   * 正在跑的轮里 agent 已经登记、还没落快照的文件
   */
  getChangeBuffer(): FileChange[] {
    const out: FileChange[] = [];
    const seen = new Set<string>();
    for (const t of this.turns.values()) {
      for (const [rel, pre] of t.files) {
        if (seen.has(rel) || pre.untrackable) continue;
        seen.add(rel);
        out.push({ type: pre.existed ? 'modify' : 'create', path: rel, timestamp: Date.now() });
      }
    }
    return out;
  }

  /**
   * 正在跑的轮里的改动统计
   */
  getCurrentStats(): ChangeStats {
    const stats: ChangeStats = { created: 0, modified: 0, deleted: 0, directories: 0, total: 0 };
    for (const c of this.getChangeBuffer()) {
      if (c.type === 'create') stats.created++;
      else stats.modified++;
    }
    stats.total = stats.created + stats.modified;
    return stats;
  }

  /**
   * 订阅变更事件
   */
  onFileChange(callback: ChangeCallback): () => void {
    this.changeCallbacks.add(callback);
    return () => this.changeCallbacks.delete(callback);
  }

  /**
   * 检查是否已初始化
   */
  isInitialized(): boolean {
    return this.initialized;
  }

  /** 非空 = 该工作区被守卫拒绝或仓库超限, 上层可以据此给用户提示 */
  getBlockedReason(): string | null {
    return this.blockedReason;
  }

  /**
   * 检查是否正在监控
   */
  isActive(): boolean {
    return this.turns.size > 0;
  }

  /**
   * 获取 legacy shadow 目录路径（兼容旧数据清理）
   */
  getShadowDir(): string {
    return this.shadowDir;
  }

  /**
   * 获取私有 checkpoint git 仓库路径
   */
  getRepositoryDir(): string {
    return this.shadowGitDir;
  }

  // ==================== 私有辅助方法 ====================

  /**
   * 格式化 commit message
   */
  private formatCommitMessage(label: string, stats: ChangeStats, sessionId?: string, messageIndex = 0): string {
    const sessionInfo = sessionId
      ? `\n\nSession: ${sessionId}\nMessage: ${messageIndex}`
      : '';

    return `${label}

Stats: +${stats.created} ~${stats.modified} -${stats.deleted} d${stats.directories}${sessionInfo}`;
  }

  /**
   * 解析 commit message
   */
  private parseCommitMessage(message: string): {
    label: string;
    sessionId: string;
    messageIndex: number;
    stats: ChangeStats;
  } {
    const lines = message.split('\n');
    const label = lines[0] || 'Unknown';

    let sessionId = '';
    let messageIndex = 0;
    const stats: ChangeStats = { created: 0, modified: 0, deleted: 0, directories: 0, total: 0 };

    for (const line of lines) {
      if (line.startsWith('Session:')) {
        sessionId = line.replace('Session:', '').trim();
      } else if (line.startsWith('Message:')) {
        messageIndex = parseInt(line.replace('Message:', '').trim()) || 0;
      } else if (line.startsWith('Stats:')) {
        const match = line.match(/\+(\d+)\s+~(\d+)\s+-(\d+)\s+d(\d+)/);
        if (match) {
          stats.created = parseInt(match[1]);
          stats.modified = parseInt(match[2]);
          stats.deleted = parseInt(match[3]);
          stats.directories = parseInt(match[4]);
          stats.total = stats.created + stats.modified + stats.deleted + stats.directories;
        }
      }
    }

    return { label, sessionId, messageIndex, stats };
  }

  /**
   * 获取文件状态
   */
  private getFileStatus(file: { file: string; insertions?: number; deletions?: number }): 'A' | 'M' | 'D' | 'R' {
    const insertions = file.insertions ?? 0;
    const deletions = file.deletions ?? 0;
    if (insertions > 0 && deletions === 0) return 'A';
    if (deletions > 0 && insertions === 0) return 'D';
    return 'M';
  }

  /**
   * 把超过单文件上限 / 属于 SNAPSHOT_SKIP_EXTENSIONS 的已跟踪文件移出 index 并落一个快照, 返回移出了几个。
   * 只动 shadow 仓的 index, 工作区文件不碰。
   */
  private async untrackOversizedFiles(): Promise<number> {
    try {
      const tree = await this.git.raw(['ls-tree', '-r', '-l', '-z', 'HEAD']);
      const oversized: string[] = [];
      for (const entry of tree.split('\0')) {
        /* <mode> SP <type> SP <hash> SP+ <size> TAB <path> */
        const tab = entry.indexOf('\t');
        if (tab < 0) continue;
        const [, type, , size] = entry.slice(0, tab).trim().split(/\s+/);
        const file = entry.slice(tab + 1);
        if (type === 'blob' && (
          Number(size) > ShadowGitCheckpoint.MAX_TRACKED_FILE_BYTES
          || ShadowGitCheckpoint.SNAPSHOT_SKIP_EXTENSIONS.includes(path.extname(file).toLowerCase())
        )) {
          oversized.push(file);
        }
      }
      if (oversized.length === 0) return 0;
      for (let i = 0; i < oversized.length; i += ShadowGitCheckpoint.ADD_BATCH) {
        await this.git.raw(['rm', '--cached', '--ignore-unmatch', '-q', '--',
          ...oversized.slice(i, i + ShadowGitCheckpoint.ADD_BATCH)]);
      }
      await this.git.commit(`Untrack oversized files\n\nStats: +0 ~0 -${oversized.length} d0`);
      cliLogger.warn('CHECKPOINT', `从快照里移出 ${oversized.length} 个大文件 / 安装包等产物`);
      return oversized.length;
    } catch (error) {
      cliLogger.warn('CHECKPOINT', 'untrack oversized files failed', { error });
      return 0;
    }
  }

  /**
   * 把历史截断到只剩最近 keepCount 个 checkpoint。
   *
   *   从 cleanupOldCheckpoints 里抽出来 —— 字节预算那条路要再截一次, 两处一份实现。
   *   失败不抛: filter-branch 在某些仓库形态下会失败, 那时退回"只 GC", 行为跟以前一样。
   */
  private async truncateHistoryTo(keepCount: number): Promise<boolean> {
    const checkpoints = await this.getCheckpoints(keepCount + 10);
    if (checkpoints.length <= keepCount) return false;
    const keepFrom = checkpoints[keepCount - 1];
    if (!keepFrom?.id) return false;
    try {
      /* 将最老保留点变为新的 root commit（orphan） */
      await this.git.raw(['replace', '--graft', keepFrom.id]);
      await this.git.raw(['filter-branch', '--', '--all']);
      const refs = await this.git.raw(['for-each-ref', '--format=%(refname)', 'refs/replace/']);
      for (const ref of refs.trim().split('\n').filter(Boolean)) {
        await this.git.raw(['update-ref', '-d', ref]);
      }
      return true;
    } catch {
      cliLogger.debug('CHECKPOINT', 'History truncation failed, falling back to GC only');
      return false;
    }
  }

  private async cleanupOldCheckpoints(): Promise<void> {
    try {
      const checkpoints = await this.getCheckpoints(this.config.maxCheckpoints + 10);

      if (checkpoints.length > this.config.maxCheckpoints) {
        const toRemove = checkpoints.length - this.config.maxCheckpoints;
        cliLogger.debug('CHECKPOINT', `Pruning ${toRemove} old checkpoints (${checkpoints.length} > ${this.config.maxCheckpoints})`);
        await this.truncateHistoryTo(this.config.maxCheckpoints);
        // 强制 GC 回收空间
        await this.compressRepository();
      }

      // 定期 GC：每 10 个 checkpoint 压缩一次
      if (checkpoints.length > 0 && checkpoints.length % 10 === 0) {
        await this.compressRepository();
      }

      const MAX_REPO_BYTES = 200 * 1024 * 1024;
      const MIN_KEEP = 10;
      let repoSize = await this.getRepositorySize();
      /* 超预算先把大文件移出跟踪 —— 每个快照是整棵树, 大文件一旦进了 index 就跟着后面每一个
       * 快照走, 截多少历史都甩不掉 (11-10 前 mkdir 整目录 add 的漏洞留下的)。移出之后
       * 旧快照随下面的截断逐步退出, gc 才真能回收; 这一轮先别停用快照, 给它自愈的机会。 */
      const untracked = repoSize > MAX_REPO_BYTES ? await this.untrackOversizedFiles() : 0;
      if (repoSize > MAX_REPO_BYTES) {
        let keep = this.config.maxCheckpoints;
        for (let round = 0; round < 3 && repoSize > MAX_REPO_BYTES && keep > MIN_KEEP; round++) {
          keep = Math.max(MIN_KEEP, Math.floor(keep / 2));
          cliLogger.warn('CHECKPOINT',
            `shadow 仓 ${this.formatFileSize(repoSize)} 超过预算 ${this.formatFileSize(MAX_REPO_BYTES)}, `
            + `把保留条数压到 ${keep} 再压缩`);
          const truncated = await this.truncateHistoryTo(keep);
          await this.compressRepository();
          repoSize = await this.getRepositorySize();
          if (!truncated) break;   /* 截不动就别空转三轮 */
        }
        if (repoSize > MAX_REPO_BYTES && untracked === 0) {
          /* 硬失败: 截历史 + GC 都压不下去 (常见于工作区被拖进几十万小文件, 或 filter-branch
           * 在超大仓上失败)。继续每轮往里写只会把盘吃光 —— 直接停用这个工作区的快照,
           * 已提交的历史保留着, 用户仍可在 设置 → 存储 里手动清。 */
          this.blockedReason =
            `快照仓库已有 ${this.formatFileSize(repoSize)}, 超过上限 `
            + `${this.formatFileSize(MAX_REPO_BYTES)} 且压缩后仍降不下来, 已停用该工作区的文件快照`;
          cliLogger.error('CHECKPOINT', this.blockedReason + ' —— 要彻底清掉请在 设置 → 存储 里操作');
          await this.stopWatching();
        }
      }
    } catch (error) {
      cliLogger.error('CHECKPOINT', 'Failed to cleanup checkpoints', { error });
    }
  }

  /**
   * 压缩 Git 仓库以节省磁盘空间
   */
  async compressRepository(): Promise<{ success: boolean; savedBytes?: number }> {
    if (this.blockedReason || !this.initialized) {
      return { success: false };
    }

    try {
      // 获取压缩前的仓库大小
      const beforeSize = await this.getRepositorySize();

      cliLogger.debug('CHECKPOINT', 'Compressing repository...');

      // 1. 清理未引用的对象
      await this.git.raw(['reflog', 'expire', '--expire=now', '--all']);

      await this.git.raw(['gc', '--prune=now']);

      // 获取压缩后的仓库大小
      const afterSize = await this.getRepositorySize();
      const savedBytes = beforeSize - afterSize;

      cliLogger.debug('CHECKPOINT', `Repository compressed: ${this.formatFileSize(beforeSize)} → ${this.formatFileSize(afterSize)} (saved ${this.formatFileSize(savedBytes)})`);

      return { success: true, savedBytes };
    } catch (error) {
      cliLogger.error('CHECKPOINT', 'Failed to compress repository', { error });
      return { success: false };
    }
  }

  /**
   * 获取 shadow git 仓库大小
   */
  private async getRepositorySize(): Promise<number> {
    let totalSize = 0;

    const calculateSize = async (dirPath: string) => {
      try {
        const entries = await fs.readdir(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(dirPath, entry.name);
          if (entry.isDirectory()) {
            await calculateSize(fullPath);
          } else if (entry.isFile()) {
            const stat = await fs.stat(fullPath);
            totalSize += stat.size;
          }
        }
      } catch {
        // 忽略无法访问的目录
      }
    };

    await calculateSize(this.shadowGitDir);
    return totalSize;
  }

  /**
   * 获取存储统计信息
   */
  async getStorageStats(): Promise<{
    repositorySize: number;
    shadowDirSize: number;
    checkpointCount: number;
    oldestCheckpoint?: { id: string; timestamp: number };
    newestCheckpoint?: { id: string; timestamp: number };
  }> {
    const repositorySize = await this.getRepositorySize();

    let shadowDirSize = 0;
    const calculateShadowSize = async (dirPath: string) => {
      try {
        const entries = await fs.readdir(dirPath, { withFileTypes: true });
        for (const entry of entries) {
          const fullPath = path.join(dirPath, entry.name);
          if (entry.isDirectory() && entry.name !== '.git') {
            await calculateShadowSize(fullPath);
          } else if (entry.isFile()) {
            const stat = await fs.stat(fullPath);
            shadowDirSize += stat.size;
          }
        }
      } catch {
        // 忽略
      }
    };
    await calculateShadowSize(this.shadowDir);

    const checkpoints = await this.getCheckpoints(1000);

    return {
      repositorySize,
      shadowDirSize,
      checkpointCount: checkpoints.length,
      oldestCheckpoint: checkpoints.length > 0 ? {
        id: checkpoints[checkpoints.length - 1].id,
        timestamp: checkpoints[checkpoints.length - 1].timestamp,
      } : undefined,
      newestCheckpoint: checkpoints.length > 0 ? {
        id: checkpoints[0].id,
        timestamp: checkpoints[0].timestamp,
      } : undefined,
    };
  }

  /**
   * 清理 stale Git lock 文件
   * 当 git 进程异常退出时可能遗留 index.lock 文件
   */
  private async cleanStaleLocks(): Promise<void> {
    const lockFile = path.join(this.shadowGitDir, 'index.lock');
    try {
      const exists = fsSync.existsSync(lockFile);
      if (exists) {
        // 检查 lock 文件年龄，只删除超过 10 秒的 lock（避免删除正在使用的）
        const stat = await fs.stat(lockFile);
        const ageMs = Date.now() - stat.mtimeMs;
        if (ageMs > 10000) {
          await fs.unlink(lockFile);
          cliLogger.debug('CHECKPOINT', 'Cleaned stale lock file');
        }
      }
    } catch (error) {
      // 忽略清理失败
    }
  }

  /**
   * 带锁和重试的 Git 操作包装器
   * 确保同一时间只有一个 git 操作在执行，避免 index.lock 冲突
   */
  private async withGitLock<T>(operation: () => Promise<T>): Promise<T> {
    // 在锁队列中排队
    const previousLock = this.gitOperationLock;
    let resolveLock: (value?: any) => void = () => {};

    this.gitOperationLock = new Promise((resolve) => {
      resolveLock = resolve;
    });

    try {
      // 等待前面的操作完成
      await previousLock;

      // 带重试执行操作
      let lastError: any;
      for (let attempt = 1; attempt <= this.GIT_RETRY_ATTEMPTS; attempt++) {
        try {
          // 在重试前清理 stale lock
          if (attempt > 1) {
            await this.cleanStaleLocks();
            // 延迟重试
            await new Promise(resolve => setTimeout(resolve, this.GIT_RETRY_DELAY_MS));
          }

          const result = await operation();
          return result;
        } catch (error: any) {
          lastError = error;

          // 检查是否是 lock 文件错误
          const isLockError = error.message && (
            error.message.includes('index.lock') ||
            error.message.includes('File exists')
          );

          if (!isLockError || attempt === this.GIT_RETRY_ATTEMPTS) {
            // 不是 lock 错误，或已达到最大重试次数
            throw error;
          }

          cliLogger.warn('CHECKPOINT', `Git operation failed (attempt ${attempt}/${this.GIT_RETRY_ATTEMPTS}), retrying...`);
        }
      }

      throw lastError;
    } finally {
      // 释放锁
      resolveLock!();
    }
  }

  /**
   * 销毁实例
   */
  async destroy(): Promise<void> {
    await this.stopWatching();
    this.unsubscribeWrites?.();
    this.unsubscribeWrites = null;
    if (this.maintenanceTimer) clearTimeout(this.maintenanceTimer);
    this.maintenanceTimer = null;
    this.initialized = false;
    this.changeCallbacks.clear();
    cliLogger.debug('CHECKPOINT', 'Instance destroyed');
  }
}
