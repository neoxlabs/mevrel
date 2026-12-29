/** Agent 官方 logo (客户端 assets/plugin-logos 里已有的那套, 打包时随 vite 一起出); Neox 用自家漩涡标 */
import neoxMark from '../../../assets/brand/mark-ring-96.webp?inline';

const RAW = import.meta.glob<string>('../../../assets/plugin-logos/{codex.svg,claude-code.png,kimi-code.svg,grok.svg,opencode.png}', { eager: true, query: '?url', import: 'default' });
const byFile = Object.fromEntries(Object.entries(RAW).map(([p, u]) => [p.slice(p.lastIndexOf('/') + 1), u]));
const FILE: Record<string, string> = {
  codex: 'codex.svg',
  claude_code: 'claude-code.png',
  kimi: 'kimi-code.svg',
  grok: 'grok.svg',
  opencode: 'opencode.png',
};
export const agentLogo = (id: string | undefined): string | undefined => {
  if (id === 'neox') return neoxMark;
  return id && FILE[id] ? byFile[FILE[id]] : undefined;
};

export const AGENT_NAME: Record<string, string> = { neox: 'Mevrel', codex: 'Codex', claude_code: 'Claude Code', kimi: 'Kimi Code', grok: 'Grok', opencode: 'OpenCode' };

/** 进程名用的短名 (codex-1 / claudecode-2 / neox-1) */
const SHORT: Record<string, string> = { neox: 'neox', codex: 'codex', claude_code: 'claudecode', kimi: 'kimi', grok: 'grok', opencode: 'opencode' };

/**
 * 一个任务里各进程的名字: 同一家按加入先后编号 —— codex-1、codex-2、claudecode-1。
 * procs 要按「主会话在前, 其余按加入先后」排好。
 */
export function procNames(procs: Array<{ sessionId: string; agent: string }>): Map<string, string> {
  const seen = new Map<string, number>();
  const out = new Map<string, string>();
  for (const p of procs) {
    const n = (seen.get(p.agent) ?? 0) + 1;
    seen.set(p.agent, n);
    out.set(p.sessionId, `${SHORT[p.agent] ?? p.agent}-${n}`);
  }
  return out;
}
