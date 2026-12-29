
import * as fs from 'node:fs';
import * as path from 'node:path';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';
import { EXTERNAL_AGENT_FORBIDDEN_COMMANDS, type ExternalAgentStreamFormat, type PluginExternalAgentDefinition } from '@mevrel/platform/shared/plugin-external-agent.js';
import { validateExternalAgents } from '../plugins/externalAgent/validate.js';

export type CustomAgent = {
  id: string;
  name: string;
  command: string;
  /** 参数, 必须有一个是 {{prompt}} (可选 {{model}} / {{workdir}}); acp 相反: 不放 {{prompt}}, 可以为空 */
  args: string[];
  format: ExternalAgentStreamFormat;
  /** 默认 worktree 隔离 */
  isolation?: 'worktree' | 'workspace';
};

export const CUSTOM_SOURCE = 'neox:custom-agents';
/* acp (V-02): 支持 Agent Client Protocol 的 Agent (如 `gemini --experimental-acp`), 任务书走协议、不进参数 */
const FORMATS: readonly ExternalAgentStreamFormat[] = ['text', 'claude-stream-json', 'codex-json', 'opencode-json', 'kimi-stream-json', 'pi-json', 'agy-stream-json', 'zcode-stream-json', 'droid-stream-json', 'cline-json', 'acp'];

const fileOf = () => path.join(neoxHome('agent-hub'), 'custom-agents.json');

export function loadCustomAgents(file = fileOf()): CustomAgent[] {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (Array.isArray(raw?.agents) ? raw.agents : []).filter((a: CustomAgent) => !checkCustomAgent(a).length);
  } catch {
    return [];
  }
}

function save(list: CustomAgent[], file: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, agents: list }, null, 2), { mode: 0o600 });
}

/** 把一行参数拆成数组: 按空白分, 引号里的算一个 (不做变量展开 —— 不经过 shell) */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(line))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

export function slugId(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 24).replace(/_+$/, '');
  return `custom_${s || 'agent'}`;
}

export function toDefinition(c: CustomAgent): PluginExternalAgentDefinition {
  return {
    id: c.id,
    displayName: { en: c.name, zh: c.name },
    description: { en: `Custom agent: ${c.command}`, zh: `自定义 Agent: ${c.command}` },
    command: c.command,
    detect: { args: ['--version'], installHint: { en: `Install \`${c.command}\` and make sure it is on PATH.`, zh: `先装好 \`${c.command}\`，并确认它在 PATH 里。` } },
    argsTemplate: c.args,
    streamFormat: c.format,
    isolation: c.isolation ?? 'worktree',
  };
}

/** 人话的校验结果 (空数组 = 没问题) */
export function checkCustomAgent(c: Partial<CustomAgent>): string[] {
  const errs: string[] = [];
  if (!c || typeof c !== 'object') return ['格式不对'];
  if (!c.name || !String(c.name).trim()) errs.push('要有名字');
  if (!c.id || !/^custom_[a-z0-9_]{1,24}$/.test(c.id)) errs.push('id 不对');
  /* 跟插件清单同一条规矩: 只认 PATH 上的裸命令名, 不收路径、不收 sh / node / python 这类解释器 (那等于任意执行) */
  if (!c.command || !/^[\w.@+-]+$/.test(c.command)) errs.push('命令只能是 PATH 上的一个命令名 (比如 cursor-agent), 不带路径和空格');
  else if (EXTERNAL_AGENT_FORBIDDEN_COMMANDS.has(c.command.toLowerCase())) errs.push(`不能直接用 ${c.command} 这类解释器, 填 Agent 自己的命令`);
  if (c.format === 'acp') {
    if (!Array.isArray(c.args) || c.args.includes('{{prompt}}')) errs.push('ACP 的任务书走协议, 参数里不放 {{prompt}}');
  } else if (!Array.isArray(c.args) || !c.args.includes('{{prompt}}')) errs.push('参数里要有 {{prompt}} (任务书放的位置)');
  if (!c.format || !FORMATS.includes(c.format)) errs.push('输出格式不认识');
  if (!errs.length) {
    /* 兜底: 插件清单那套校验还有别的规矩, 没过就给一句人话, 细节留日志 */
    const v = validateExternalAgents([toDefinition(c as CustomAgent)]);
    if (v.errors.length) errs.push(`这个配置不能用 (${v.errors[0].replace(/^externalAgents\[\d+\]\./, '').slice(0, 80)})`);
  }
  return errs;
}

export function upsertCustomAgent(input: { name: string; command: string; args: string | string[]; format: ExternalAgentStreamFormat; isolation?: 'worktree' | 'workspace'; id?: string }, file = fileOf()): { ok: true; agent: CustomAgent } | { ok: false; errors: string[] } {
  const list = loadCustomAgents(file);
  const agent: CustomAgent = {
    id: input.id ?? slugId(input.name),
    name: input.name.trim(),
    command: input.command.trim(),
    args: Array.isArray(input.args) ? input.args : splitArgs(input.args),
    format: input.format,
    ...(input.isolation ? { isolation: input.isolation } : {}),
  };
  const errors = checkCustomAgent(agent);
  if (errors.length) return { ok: false, errors };
  save([...list.filter((a) => a.id !== agent.id), agent], file);
  return { ok: true, agent };
}

export function removeCustomAgent(id: string, file = fileOf()): void {
  save(loadCustomAgents(file).filter((a) => a.id !== id), file);
}
