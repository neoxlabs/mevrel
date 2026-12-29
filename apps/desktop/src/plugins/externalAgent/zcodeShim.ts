/**
 * 11-27 ZCode 命令行 (App 里的 glm/zcode.cjs) 的登录凭据存系统钥匙串: 它 `import("@napi-rs/keyring")`,
 * 而这个包只在 App 的 app.asar 里 (原生 .node 在 app.asar.unpacked)。系统 node 找不到它 → 报
 * 「System credential storage is unavailable」, 登录 / 派活都起不来。ESM 的 import() 不认 NODE_PATH,
 * 所以给 node 挂一个 --import 钩子: 只把 `@napi-rs/keyring` 这一个名字指到 App 自带的原生模块, 别的不动。
 *
 * 钩子文件写在 ~/.neox/agent-hub/zcode-shim/ (内容没变不重写)。找不到原生模块 → null, 照原样跑。
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { neoxHome } from '@mevrel/kernel/platform/neoxHome.js';

/** zcode.cjs 所在 App 里的钥匙串原生模块 (按本机架构) */
export function zcodeKeyringNative(cjs: string, exists: (p: string) => boolean = fs.existsSync): string | null {
  const m = /^(.*\.app)\/Contents\/Resources\/glm\/zcode\.cjs$/.exec(cjs);
  if (!m) return null;
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const file = path.join(m[1], 'Contents', 'Resources', 'app.asar.unpacked', 'node_modules', '@napi-rs', `keyring-darwin-${arch}`, `keyring.darwin-${arch}.node`);
  return exists(file) ? file : null;
}

/** 三个小文件的内容 (纯函数, 单测看这个) */
export function zcodeShimFiles(native: string): Record<string, string> {
  return {
    'keyring.mjs': [
      "import { createRequire } from 'node:module';",
      `const m = createRequire(import.meta.url)(${JSON.stringify(native)});`,
      'export const { AsyncEntry, Entry, findCredentials, findCredentialsAsync } = m;',
      'export default m;',
      '',
    ].join('\n'),
    'hook.mjs': [
      "const target = new URL('./keyring.mjs', import.meta.url).href;",
      'export async function resolve(spec, ctx, next) {',
      "  if (spec === '@napi-rs/keyring') return { url: target, shortCircuit: true };",
      '  return next(spec, ctx);',
      '}',
      '',
    ].join('\n'),
    'register.mjs': [
      "import { register } from 'node:module';",
      "register('./hook.mjs', import.meta.url);",
      '',
    ].join('\n'),
  };
}

/** 写好钩子, 返回给 `node --import` 的 file:// 地址; 用不上 (不是 App 里的 zcode.cjs / 没原生模块 / 写不进) → null */
export function ensureZcodeShim(cjs: string, dir = neoxHome('agent-hub', 'zcode-shim')): string | null {
  const native = zcodeKeyringNative(cjs);
  if (!native) return null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(zcodeShimFiles(native))) {
      const f = path.join(dir, name);
      let old: string | null = null;
      try { old = fs.readFileSync(f, 'utf8'); } catch { /* 第一次 */ }
      if (old !== text) fs.writeFileSync(f, text);
    }
    return pathToFileURL(path.join(dir, 'register.mjs')).href;
  } catch { return null; }
}
