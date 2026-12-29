#!/usr/bin/env node

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIR = new Set(['node_modules', 'dist', 'out', 'build', '.git', 'vendor', '__tests__']);

/** 会等的 locator/page 方法。纯同步的 (count/first/nth) 不在内。 */
const WAITING_METHODS = [
  'click', 'dblclick', 'fill', 'type', 'press', 'hover', 'check', 'uncheck',
  'selectOption', 'setInputFiles', 'boundingBox', 'scrollIntoViewIfNeeded',
  'waitForSelector', 'waitForFunction', 'waitForURL', 'waitForLoadState',
  'innerText', 'textContent', 'inputValue', 'getAttribute', 'screenshot',
];

function walk(dir, out = []) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) { if (!SKIP_DIR.has(e.name)) walk(p, out); continue; }
    if (/\.ts$/.test(e.name) && !/\.d\.ts$/.test(e.name)) out.push(p);
  }
  return out;
}

/* 只管真正驱动浏览器的那几个目录 —— 全仓扫会有大量同名方法的误报 */
const TARGET_DIRS = [
  'packages/core/src/runtime/browser',
  'packages/test-harness/src/harness',
];

const offenders = [];
for (const rel of TARGET_DIRS) {
  const abs = join(REPO_ROOT, rel);
  try { if (!statSync(abs).isDirectory()) continue; } catch { continue; }
  for (const file of walk(abs)) {
    const src = readFileSync(file, 'utf8');
    const lines = src.split('\n');
    for (const [i, line] of lines.entries()) {
      if (line.trim().startsWith('*') || line.trim().startsWith('//')) continue;
      for (const m of WAITING_METHODS) {
        const re = new RegExp(`await\\s[^;]*\\.${m}\\(\\s*\\)`);
        if (re.test(line)) {
          offenders.push({ file: relative(REPO_ROOT, file), line: i + 1, method: m, text: line.trim().slice(0, 110) });
        }
      }
    }
  }
}

if (!offenders.length) {
  console.log('[pw-timeout] ✓ 干净 — 浏览器层没有"用默认 30 秒超时"的等待调用');
  process.exit(0);
}

console.error('\n[pw-timeout] ✗ 这些 Playwright 调用没给 timeout, 会用默认的 **30 秒**:\n');
for (const o of offenders) {
  console.error(`  ${o.file}:${o.line}  .${o.method}()`);
  console.error(`      ${o.text}`);
}
console.error('\n  agent 场景里没有哪个动作值得等 30 秒。显式给一个 (通常 800~5000ms),');
console.error('  等不到就快速失败并把原因回报给模型 —— 那比傻等有用得多。\n');
process.exit(1);
