
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { redactConfigText } from './agentProfile.js';

export type DshModel = { provider: string | null; model: string | null };
export type DshInfo = {
  home: string;
  profiles: string[];
  /** headless profile (派活用) 叠出来的默认模型, 和它来自哪一层 */
  defaultModel: (DshModel & { from: 'bundle' | 'user' }) | null;
  /** 用户自己的覆盖层 (headless): 条数 + 原文 (密钥打码) */
  userPatch: { file: string; entries: number; raw: string } | null;
  sessions: number;
};

/** 纯函数: 一段 patch YAML 里 agent-default-model 的 provider / model (找不到 → null) */
export function findDefaultModel(yaml: string): DshModel | null {
  const lines = yaml.split('\n');
  const i = lines.findIndex((l) => /^\s*-\s*id:\s*['"]?agent-default-model['"]?\s*$/.test(l));
  if (i < 0) return null;
  const out: DshModel = { provider: null, model: null };
  for (let j = i + 1; j < lines.length; j++) {
    if (/^\s*-\s*id:/.test(lines[j])) break;
    const m = /^\s*(provider|model):\s*['"]?([^'"#\s]+)['"]?/.exec(lines[j]);
    if (m) out[m[1] as 'provider' | 'model'] = m[2];
  }
  return out.provider || out.model ? out : null;
}

/** 纯函数: 用户覆盖层有几条 (顶层 YAML 数组里以「- 」开头的项; 只有 [] 就是 0) */
export function countPatchEntries(yaml: string): number {
  const body = yaml.split('\n').filter((l) => !/^\s*#/.test(l) && l.trim());
  if (body.length === 1 && body[0].trim() === '[]') return 0;
  return body.filter((l) => /^-\s/.test(l)).length;
}

const read = (f: string) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };

export function dshInfo(home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')): DshInfo {
  let profiles: string[] = [];
  try { profiles = fs.readdirSync(path.join(home, 'profiles'), { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'node_modules').map((d) => d.name).sort(); } catch { /* 没装 / 没跑过 */ }
  const userFile = path.join(home, 'profiles', 'headless', 'cordis.patch.yml');
  const userRaw = read(userFile);
  const bundleRaw = read(path.join(home, 'profiles', 'node_modules', '@deepseek-ai', 'dsh-base', 'cordis.patch.yml'));
  const fromUser = userRaw ? findDefaultModel(userRaw) : null;
  const fromBundle = bundleRaw ? findDefaultModel(bundleRaw) : null;
  let sessions = 0;
  try { sessions = fs.readdirSync(path.join(home, 'sessions')).length; } catch { /* 没有 */ }
  return {
    home,
    profiles,
    defaultModel: fromUser ? { ...fromUser, from: 'user' } : fromBundle ? { ...fromBundle, from: 'bundle' } : null,
    userPatch: userRaw === null ? null : { file: userFile, entries: countPatchEntries(userRaw), raw: redactConfigText(userRaw).slice(0, 8000) },
    sessions,
  };
}
