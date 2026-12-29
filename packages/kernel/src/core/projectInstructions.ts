
import { readFile } from 'fs/promises';
import { existsSync, statSync } from 'fs';
import { createHash } from 'crypto';
import path from 'path';
import { cliLogger } from '../platform/cliLogger.js';
import { NEOX_HOME_DIRNAME } from '../platform/neoxHome.js';
import { createSessionScopedStore } from './sessionScope.js';

// ==================== 类型定义 ====================

export interface ProjectInstructions {
  /** 合并后的完整指令文本 */
  content: string;
  /** 内容 hash（用于缓存校验） */
  contentHash: string;
  /** 加载的指令文件来源 */
  sources: Array<{
    path: string;
    level: 'workspace' | 'parent' | 'user';
    lines: number;
  }>;
  /**
   * 读失败的候选文件 —— **不含** ENOENT/ENOTDIR.
   *
   * "没有指令文件" 是绝大多数目录的正常状态, 不进这里, 也不该上屏。
   * 进这里的是 "文件在, 但我们读不了" (EACCES / EISDIR / EMFILE ...) ——
   * 用户本意是有这份指令, 静默忽略就是老 bug 的翻版, 必须出可见的错误卡。
   */
  failures: Array<{
    path: string;
    code: string;
    message: string;
  }>;
  /** 加载时间戳 */
  loadedAt: number;
}

/** 扫描的文件名列表（同级只取第一个命中；顺序 = 优先级） */
const INSTRUCTION_FILENAMES = [
  '.mevrel/INSTRUCTIONS.md',
  '.neox/INSTRUCTIONS.md',
  'MEVREL.md',
  'NEOX.md',
  'AGENTS.md',
  '.cursorrules',
  'CLAUDE.md',
];

function projectFiles(dir: string) {
  // A deliberately cleared file must not resurrect obsolete instructions.
  return INSTRUCTION_FILENAMES.filter((_, i, paths) =>
    (i !== 1 && i !== 3) || !existsSync(path.join(dir, paths[i - 1]!)));
}

const USER_INSTRUCTION_PATH = `${NEOX_HOME_DIRNAME}/INSTRUCTIONS.md`;

/** 最大向上扫描层级 */
const MAX_PARENT_SCAN_DEPTH = 5;

/** 指令最大总长度（字符）— 防止过大指令破坏 context budget */
const MAX_INSTRUCTIONS_CHARS = 20_000;

// ==================== 加载器 ====================

/**
 * 加载项目指令
 *
 * 启动时调用一次，结果缓存。只在 hash 变化时刷新。
 */
export async function loadProjectInstructions(workDir: string): Promise<ProjectInstructions> {
  const sources: ProjectInstructions['sources'] = [];
  const failures: ProjectInstructions['failures'] = [];
  const parts: string[] = [];

  // 1. workspace 级
  const files = projectFiles(workDir);
  for (const group of [files.filter(f => f.includes('/')), files.filter(f => !f.includes('/'))]) {
    for (const filename of group) {
      const content = await tryReadFile(path.join(workDir, filename), failures);
      if (content !== null) {
        parts.push(content);
        sources.push({
          path: path.join(workDir, filename),
          level: 'workspace',
          lines: content.split('\n').length,
        });
        break; // 同组只取第一个匹配
      }
    }
  }

  // 2. 上级目录扫描（monorepo 场景）
  let currentDir = path.dirname(workDir);
  let depth = 0;
  while (depth < MAX_PARENT_SCAN_DEPTH && currentDir !== path.dirname(currentDir)) {
    for (const filename of projectFiles(currentDir)) {
      const filePath = path.join(currentDir, filename);
      // 不重复加载已找到的
      if (sources.some(s => s.path === filePath)) continue;

      const content = await tryReadFile(filePath, failures);
      if (content !== null) {
        parts.push(content);
        sources.push({
          path: filePath,
          level: 'parent',
          lines: content.split('\n').length,
        });
        break;
      }
    }
    currentDir = path.dirname(currentDir);
    depth++;
  }

  // 3. 用户级 (~/.neox/INSTRUCTIONS.md)
  const userPath = path.join(process.env.HOME || process.env.USERPROFILE || '', USER_INSTRUCTION_PATH);
  if (!sources.some(s => s.path === userPath)) {
    const content = await tryReadFile(userPath, failures);
    if (content !== null) {
      parts.push(content);
      sources.push({
        path: userPath,
        level: 'user',
        lines: content.split('\n').length,
      });
    }
  }

  // 合并 + 截断
  let merged = parts.join('\n\n---\n\n');
  if (merged.length > MAX_INSTRUCTIONS_CHARS) {
    merged = merged.substring(0, MAX_INSTRUCTIONS_CHARS) + '\n\n[... instructions truncated]';
    cliLogger.warn('INSTRUCTIONS', `Project instructions truncated to ${MAX_INSTRUCTIONS_CHARS} chars`);
  }

  const contentHash = createHash('sha256').update(merged).digest('hex').substring(0, 16);

  if (sources.length > 0) {
    cliLogger.info('INSTRUCTIONS', `Loaded ${sources.length} instruction file(s): ${sources.map(s => s.path).join(', ')}`);
  }

  return {
    content: merged,
    contentHash,
    sources,
    failures,
    loadedAt: Date.now(),
  };
}

/**
 * 检查指令是否发生变化（用于决定是否刷新）
 */
export async function hasInstructionsChanged(
  workDir: string,
  previousHash: string,
): Promise<boolean> {
  const current = await loadProjectInstructions(workDir);
  return current.contentHash !== previousHash;
}

export function formatInstructionsForPrompt(instructions: ProjectInstructions): string {
  if (!instructions.content) return '';

  const sourceLabels = instructions.sources.map(s => {
    const label = s.level === 'workspace' ? 'project' : s.level;
    return `${label}: ${path.basename(path.dirname(s.path))}/${path.basename(s.path)}`;
  });

  return [
    '## Project Instructions',
    '',
    `Sources: ${sourceLabels.join(', ')}`,
    '',
    instructions.content,
  ].join('\n');
}

// ==================== 内部工具 ====================

async function tryReadFile(
  filePath: string,
  failures: ProjectInstructions['failures'],
): Promise<string | null> {
  let content: string;
  try {
    content = await readFile(filePath, 'utf-8');
  } catch (err: any) {
    const code = err?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null; // 正常: 没这个文件
    const message = err?.message ?? String(err);
    /* 记进 failures —— 消费端 (agenticRuntime) 会把它渲成 timeline 上的错误卡.
     * 只 warn 进 cliLogger 等于没说: cliLogger 仅在 CLI_DEBUG=1 落盘, 正常用户看不到. */
    failures.push({ path: filePath, code: code ?? 'UNKNOWN', message });
    cliLogger.warn(
      'INSTRUCTIONS',
      `Failed to read instruction file ${filePath}: ${code ?? ''} ${message}`.trim(),
    );
    return null;
  }

  const trimmed = content.trim();
  if (trimmed.length === 0) {
    cliLogger.debug('INSTRUCTIONS', `Instruction file is empty, ignored: ${filePath}`);
    return null;
  }
  return trimmed;
}

// ==================== 全局缓存 ====================

const _byWorkDir = new Map<string, ProjectInstructions>();

const _activeStore = createSessionScopedStore<{ instructions: ProjectInstructions; workDir: string } | null>(() => null);

export function getCachedInstructions(): ProjectInstructions | null {
  return _activeStore.get()?.instructions ?? null;
}

/** 当前激活的 workDir (未激活时 null). 测试 / 诊断用. */
export function getActiveInstructionsWorkDir(): string | null {
  return _activeStore.get()?.workDir ?? null;
}

const _fingerprintByWorkDir = new Map<string, string>();

/** 清空全部缓存 — 仅测试用. */
export function __resetProjectInstructionsCacheForTest(): void {
  _byWorkDir.clear();
  _fingerprintByWorkDir.clear();
  _activeStore.clearAll();
}

function instructionsFingerprint(workDir: string): string {
  const candidates: string[] = [];
  let dir = workDir;
  for (let depth = 0; depth <= MAX_PARENT_SCAN_DEPTH; depth++) {
    for (const filename of INSTRUCTION_FILENAMES) candidates.push(path.join(dir, filename));
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  candidates.push(path.join(process.env.HOME || process.env.USERPROFILE || '', USER_INSTRUCTION_PATH));
  return candidates.map((p) => {
    try { return String(statSync(p).mtimeMs); } catch { return '-1'; }
  }).join('|');
}

function activate(workDir: string, instructions: ProjectInstructions): ProjectInstructions {
  _byWorkDir.set(workDir, instructions);
  _activeStore.set({ instructions, workDir });
  return instructions;
}

/** 读盘并记下读之前的指纹 (先取指纹: 读的过程中有人改文件, 下一轮还能发现). */
async function loadWithFingerprint(workDir: string): Promise<ProjectInstructions> {
  const fingerprint = instructionsFingerprint(workDir);
  const loaded = await loadProjectInstructions(workDir);
  _fingerprintByWorkDir.set(workDir, fingerprint);
  return loaded;
}

/**
 * 首次加载 (runtime bridge 组装时调用一次).
 *
 * 无条件读盘并覆盖该 workDir 的槽 —— 这是"进程刚起, 以盘上为准"的断言.
 */
export async function initProjectInstructions(workDir: string): Promise<ProjectInstructions> {
  return activate(workDir, await loadWithFingerprint(workDir));
}

export async function ensureProjectInstructionsFor(workDir: string): Promise<ProjectInstructions> {
  return (await ensureProjectInstructionsForDetailed(workDir)).instructions;
}

export interface EnsureInstructionsOutcome {
  instructions: ProjectInstructions;
  freshlyLoaded: boolean;
}

export async function ensureProjectInstructionsForDetailed(
  workDir: string,
): Promise<EnsureInstructionsOutcome> {
  const hit = _byWorkDir.get(workDir);
  if (hit && _fingerprintByWorkDir.get(workDir) === instructionsFingerprint(workDir)) {
    _activeStore.set({ instructions: hit, workDir });
    return { instructions: hit, freshlyLoaded: false };
  }
  const loaded = await loadWithFingerprint(workDir);
  if (hit && loaded.contentHash === hit.contentHash) {
    /* 文件动过 (比如只是保存了一下) 但内容一样 —— 保留原对象, 不出卡, 缓存不断 */
    _activeStore.set({ instructions: hit, workDir });
    return { instructions: hit, freshlyLoaded: false };
  }
  cliLogger.info(
    'INSTRUCTIONS',
    loaded.sources.length > 0
      ? `Activated ${loaded.sources.length} instruction file(s) for ${workDir} (hash ${loaded.contentHash.substring(0, 8)})`
      : `No instruction files under ${workDir} (normal)`,
  );
  return { instructions: activate(workDir, loaded), freshlyLoaded: true };
}

export async function refreshProjectInstructions(workDir: string): Promise<boolean> {
  const previous = _byWorkDir.get(workDir);
  const oldHash = previous?.contentHash ?? '';
  const newInstructions = await loadWithFingerprint(workDir);

  if (previous && newInstructions.contentHash === oldHash) {
    /* 内容没变 —— 保留原对象引用, 绝不替换, 否则白白让下游 memo 失效. */
    _activeStore.set({ instructions: previous, workDir });
    return false;
  }

  activate(workDir, newInstructions);
  cliLogger.info(
    'INSTRUCTIONS',
    `Instructions updated for ${workDir} ` +
    `(hash: ${oldHash.substring(0, 8) || '<none>'} → ${newInstructions.contentHash.substring(0, 8)}, ` +
    `${newInstructions.sources.length} file(s))`,
  );
  return true;
}
