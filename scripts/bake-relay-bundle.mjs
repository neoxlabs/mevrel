#!/usr/bin/env node
/**
 * 把 cloud/relay 的源码 (不含测试) 烘进 CLI: `neox relay up` 要把它传到用户的 VPS 上构建,
 * npm 装的 CLI 里没有仓库目录。改了 cloud/relay 就重跑这个脚本; relayBundle 测试会拦没同步的情况。
 *
 *   node scripts/bake-relay-bundle.mjs
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dir = join(root, 'cloud/relay');
const out = join(root, 'apps/cli/src/commands/relayBundle.generated.ts');

export function relayFiles() {
  return readdirSync(dir)
    .filter((f) => (f.endsWith('.go') && !f.endsWith('_test.go')) || ['go.mod', 'go.sum', 'Dockerfile', 'docker-compose.yml'].includes(f))
    .sort()
    .map((name) => ({ name, content: readFileSync(join(dir, name), 'utf8') }));
}

const files = relayFiles();
const hash = createHash('sha256').update(files.map((f) => `${f.name}\0${f.content}`).join('\0')).digest('hex').slice(0, 16);
const body = [
  '/* 由 scripts/bake-relay-bundle.mjs 生成, 不要手改。源: cloud/relay (不含测试) */',
  `export const RELAY_BUNDLE_HASH = '${hash}';`,
  `export const RELAY_FILES: ReadonlyArray<{ name: string; content: string }> = ${JSON.stringify(files, null, 2)};`,
  '',
].join('\n');
writeFileSync(out, body);
console.log(`[bake-relay] ${files.length} files → ${out.replace(root + '/', '')} (${hash})`);
