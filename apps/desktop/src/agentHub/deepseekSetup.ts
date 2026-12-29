
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export type DeepSeekTarget = 'opencode' | 'pi';
export type DeepSeekSetupInput = {
  /** 渠道 id (写进配置的键, 也是 model 前缀): 小写字母数字 - _ */
  providerId: string;
  name?: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  home?: string;
};
export type DeepSeekSetupResult = { ok: true; file: string; backup?: string; modelRef: string } | { ok: false; error: string };

export const DEEPSEEK_OFFICIAL_BASE = 'https://api.deepseek.com';

/** 去掉 // 和 块注释 (字符串里的不动) 和尾逗号 */
export function parseJsonc(text: string): any {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j;
    } else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      i = end < 0 ? text.length : end + 1;
    } else out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

export function openCodeConfigFile(home?: string): string {
  const dir = path.join(home ? path.join(home, '.config') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'opencode');
  for (const n of ['opencode.jsonc', 'opencode.json']) if (fs.existsSync(path.join(dir, n))) return path.join(dir, n);
  return path.join(dir, 'opencode.json');
}
export const piModelsFile = (home = os.homedir()) => path.join(home, '.pi', 'agent', 'models.json');

function validate(i: DeepSeekSetupInput): string | null {
  if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(i.providerId)) return '渠道名只能用小写字母、数字、- 和 _';
  if (!/^https?:\/\/[^\s]+$/.test(i.baseUrl.trim())) return '接口地址要以 http:// 或 https:// 开头';
  if (!i.apiKey.trim()) return '缺 API Key';
  if (!/^[\w.:/-]{1,80}$/.test(i.model.trim())) return '模型名不对';
  return null;
}

function backupAndWrite(file: string, text: string): string | undefined {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let backup: string | undefined;
  if (fs.existsSync(file)) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
    backup = `${file}.bak-neox-${stamp}`;
    fs.copyFileSync(file, backup);
  }
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch { /* Windows */ }
  return backup;
}

const prettyName = (m: string) => m.replace(/^deepseek/i, 'DeepSeek').replace(/-/g, ' ').replace(/\b(v[\d.]+|flash|pro|chat|reasoner)\b/gi, (w) => w[0].toUpperCase() + w.slice(1));

export function setupOpenCode(input: DeepSeekSetupInput): DeepSeekSetupResult {
  const err = validate(input);
  if (err) return { ok: false, error: err };
  const file = openCodeConfigFile(input.home);
  let text = '';
  let cfg: any = { $schema: 'https://opencode.ai/config.json' };
  if (fs.existsSync(file)) {
    text = fs.readFileSync(file, 'utf8');
    try { cfg = text.trim() ? parseJsonc(text) : cfg; } catch { return { ok: false, error: `${file} 不是合法的 JSON, 没有改它` }; }
  }
  const id = input.providerId;
  const prev = cfg.provider?.[id] ?? {};
  const model = input.model.trim();
  cfg.provider = {
    ...(cfg.provider ?? {}),
    [id]: {
      ...prev,
      npm: prev.npm ?? '@ai-sdk/openai-compatible',
      name: input.name ?? prev.name ?? id,
      options: { ...(prev.options ?? {}), baseURL: input.baseUrl.trim(), apiKey: input.apiKey.trim() },
      models: { ...(prev.models ?? {}), [model]: prev.models?.[model] ?? { name: prettyName(model) } },
    },
  };
  const modelRef = `${id}/${model}`;
  cfg.model = modelRef;
  const head = (text.match(/^(?:[ \t]*\/\/[^\n]*\n)+/) ?? [''])[0];
  const backup = backupAndWrite(file, head + JSON.stringify(cfg, null, 2) + '\n');
  return { ok: true, file, backup, modelRef };
}

export function setupPi(input: DeepSeekSetupInput): DeepSeekSetupResult {
  const err = validate(input);
  if (err) return { ok: false, error: err };
  const file = piModelsFile(input.home);
  let cfg: any = {};
  if (fs.existsSync(file)) {
    try { const t = fs.readFileSync(file, 'utf8'); cfg = t.trim() ? JSON.parse(t) : {}; } catch { return { ok: false, error: `${file} 不是合法的 JSON, 没有改它` }; }
  }
  const id = input.providerId;
  const prev = cfg.providers?.[id] ?? {};
  const model = input.model.trim();
  const models: any[] = Array.isArray(prev.models) ? prev.models : [];
  const has = models.some((m) => (typeof m === 'string' ? m : m?.id) === model);
  cfg.providers = {
    ...(cfg.providers ?? {}),
    [id]: {
      ...prev,
      name: input.name ?? prev.name ?? id,
      baseUrl: input.baseUrl.trim(),
      apiKey: input.apiKey.trim(),
      api: prev.api ?? 'openai-completions',
      models: has ? models : [...models, { id: model, name: prettyName(model), contextWindow: 128000, maxTokens: 16384 }],
    },
  };
  const backup = backupAndWrite(file, JSON.stringify(cfg, null, 2) + '\n');
  return { ok: true, file, backup, modelRef: `${id}/${model}` };
}

export function setupDeepSeek(target: DeepSeekTarget, input: DeepSeekSetupInput): DeepSeekSetupResult {
  try {
    return target === 'opencode' ? setupOpenCode(input) : setupPi(input);
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e).split('\n')[0] };
  }
}

/** 已经接好的: 它配置里 baseUrl / 模型带 deepseek 或 a6 的渠道 (界面显示「已接 xxx」) */
export function existingDeepSeek(target: DeepSeekTarget, home?: string): Array<{ providerId: string; name?: string; model?: string }> {
  try {
    if (target === 'pi') {
      const j = JSON.parse(fs.readFileSync(piModelsFile(home), 'utf8'));
      return Object.entries((j.providers ?? {}) as Record<string, any>)
        .map(([id, p]) => ({ providerId: id, name: p?.name, model: (Array.isArray(p?.models) ? p.models : []).map((m: any) => (typeof m === 'string' ? m : m?.id)).find((m: string) => /deepseek/i.test(m ?? '')) }))
        .filter((x) => !!x.model);
    }
    const j = parseJsonc(fs.readFileSync(openCodeConfigFile(home), 'utf8'));
    return Object.entries((j.provider ?? {}) as Record<string, any>)
      .map(([id, p]) => ({ providerId: id, name: p?.name, model: Object.keys(p?.models ?? {}).find((m) => /deepseek/i.test(m)) }))
      .filter((x) => !!x.model);
  } catch {
    return [];
  }
}
