import os from 'node:os';
import path from 'node:path';

const SENSITIVE_HOME_DIRS = [
  '.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker',
  '.config/gcloud', '.config/gh',
  '.password-store', '.gpg', 'Library/Keychains',
  'Library/LaunchAgents', 'Library/LaunchDaemons',
];
const SENSITIVE_HOME_FILES = [
  '.netrc', '.pgpass', '.git-credentials',
];
/** 任意目录下命中即算敏感的文件名 (凭据/密钥)。Neox 自己的凭据文件 (auth.enc 等) 在这里按文件名收, 不再整目录收 ~/.neox。 */
const SENSITIVE_BASENAMES = new Set([
  'id_rsa', 'id_dsa', 'id_ecdsa', 'id_ed25519',
  'auth.enc', 'gateway-key.enc', 'routing.json', 'anon.key',
  '.git-credentials', 'credentials',
]);
/** 任意目录下命中即算敏感的 segment (整段相等才算)。 */
const SENSITIVE_SEGMENTS = new Set(['.ssh', '.gnupg', '.aws', '.password-store']);

/**
 * 「写进去等于拿到任意命令执行」的配置位置。
 *   .neox/settings.json · settings.local.json   hook 配置, 写一条 PreToolUse command 下个工具调用就在跑它
 *   .neox/hooks/                                同上, 脚本形态
 *   .neox/mcp.json                              一条 stdio server 就是一条任意命令
 *   .neox/config.json                           provider / 网关地址, 改了能把所有请求带去别处
 *   .git/hooks/ · .git/config · .git/info/attributes   git 一动就执行 / url.insteadOf 改推送目标
 * 只收这几个具体位置, 不收整个 .git / .neox: 那里有知识卡、技能、plans、git 对象这些正当读写的东西。
 */
function isCodeExecConfigPath(lowerSegs: string[]): boolean {
  for (let i = 0; i < lowerSegs.length; i++) {
    const rest = lowerSegs.slice(i + 1);
    if (lowerSegs[i] === '.git') {
      if (rest[0] === 'hooks') return true;
      if (rest.length === 1 && rest[0] === 'config') return true;
      if (rest.length === 2 && rest[0] === 'info' && rest[1] === 'attributes') return true;
      /* 子模块自己的 .git/modules/<name>/{config,hooks} 是同一件事 */
      if (rest[0] === 'modules' && (rest.includes('hooks') || rest[rest.length - 1] === 'config')) return true;
    }
    if (['.mevrel', '.mevrel-open', '.neox', '.neox-open'].includes(lowerSegs[i]!)) {
      if (rest.length === 1 && ['settings.json', 'settings.local.json', 'mcp.json', 'config.json'].includes(rest[0]!)) return true;
      if (rest[0] === 'hooks') return true;
    }
  }
  return false;
}

function toSegments(absPath: string): string[] {
  return path.resolve(absPath).split(/[\\/]+/).filter(Boolean);
}

function segmentsStartWith(segs: string[], prefix: string[]): boolean {
  if (prefix.length > segs.length) return false;
  return prefix.every((p, i) => segs[i]!.toLowerCase() === p.toLowerCase());
}

/** 命中凭据存储 / 可执行配置 / 系统持久化位置 → true。参数须是绝对路径。 */
export function isSensitivePath(absPath: string): boolean {
  const resolved = path.resolve(absPath);
  const segs = toSegments(resolved);
  const lowerSegs = segs.map((s) => s.toLowerCase());
  const base = path.basename(resolved);

  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (lowerSegs.some((s) => SENSITIVE_SEGMENTS.has(s))) return true;
  if (isCodeExecConfigPath(lowerSegs)) return true;

  const homeSegs = toSegments(os.homedir());
  if (segmentsStartWith(segs, homeSegs)) {
    const rel = segs.slice(homeSegs.length);
    const relLower = rel.map((s) => s.toLowerCase()).join('/');
    for (const dir of SENSITIVE_HOME_DIRS) {
      const dl = dir.toLowerCase();
      if (relLower === dl || relLower.startsWith(dl + '/')) return true;
    }
    if (rel.length === 1 && SENSITIVE_HOME_FILES.some((f) => f.toLowerCase() === relLower)) return true;
  }

  /* 系统级持久化 / 密钥位置 */
  if (lowerSegs[0] === 'etc') return true;
  if (lowerSegs[0] === 'private' && lowerSegs[1] === 'etc') return true;

  return false;
}
