#!/usr/bin/env node

const { spawnSync } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..', '..', '..');
const nativeDir = path.resolve(__dirname, '..');
const home = os.homedir();
const cargoHome = process.env.CARGO_HOME || path.join(home, '.cargo');

/* 顺序有意义: 越长越具体的前缀必须排在前面, 否则会被短前缀先吃掉。
 * 例: $HOME/.cargo 必须先于 $HOME 匹配。 */
const remaps = [
  [cargoHome, '/cargo'],
  [nativeDir, '/neox-native'],
  [repoRoot, '/build'],
  [home, '/home'],
];

const flags = remaps
  .filter(([from]) => from && from !== '/' && from !== '.')
  .map(([from, to]) => `--remap-path-prefix=${from}=${to}`);

const existing = process.env.RUSTFLAGS ? process.env.RUSTFLAGS.split(/\s+/).filter(Boolean) : [];
const rustflags = [...existing, ...flags].join(' ');

const args = process.argv.slice(2);
if (args.length === 0) args.push('build', '--platform', '--release', '--strip');

console.log('[native] remap-path-prefix:');
for (const [from, to] of remaps) console.log(`  ${from} → ${to}`);

const r = spawnSync('npx', ['napi', ...args], {
  cwd: nativeDir,
  stdio: 'inherit',
  env: { ...process.env, RUSTFLAGS: rustflags },
  shell: process.platform === 'win32',
});
if (r.status !== 0) process.exit(r.status ?? 1);

/* macOS: LC_ID_DYLIB 里还烧着一条绝对路径 —— 它在 Mach-O 的 load command 里, 既不受
 * --remap-path-prefix 影响, strings 也扫不到 (要 otool -D 才看得见), 但 `strings` 对整个
 * 最终二进制扫时会命中, 一样把构建机路径带出去:
 *     /Users/<用户名>/AI/Mevrel/packages/native/target/release/deps/libneox_native.dylib
 * .node 是被 dlopen 的, 这个 id 对加载没有实际作用, 改成 @rpath 形式最干净。 */
if (process.platform === 'darwin') {
  const fs = require('node:fs');
  for (const f of fs.readdirSync(nativeDir)) {
    if (!f.startsWith('neox-native.') || !f.endsWith('.node')) continue;
    const target = path.join(nativeDir, f);
    const res = spawnSync('install_name_tool', ['-id', `@rpath/${f}`, target], { stdio: 'pipe' });
    if (res.status === 0) console.log(`[native] install_name → @rpath/${f}`);
    else console.warn(`[native] ⚠ install_name_tool 失败 (${f}), LC_ID_DYLIB 仍含构建机路径`);
  }
}
