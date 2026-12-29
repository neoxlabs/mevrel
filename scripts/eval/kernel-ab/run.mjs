#!/usr/bin/env node
/**
 * Kernel / Harness 基线对比: 同一批场景在基线树和当前树各跑一遍, 打印对比表。
 *
 *   node scripts/eval/kernel-ab/run.mjs [baselineTree=/tmp/neox-base]
 *
 * 基线树: git worktree add --detach /tmp/neox-base 446ff6ac8, node_modules 链到本仓、
 * @mevrel/* 链到基线树自己的 packages, 并先编译基线的 kernel / platform。
 * 主 Agent 上限按各自生产配置: 基线 maxToolCalls=9999, 当前不限 (0)。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

const here = path.dirname(new URL(import.meta.url).pathname);
const current = path.resolve(here, '../../..');
const baseline = process.argv[2] || '/tmp/neox-base';
const rel = 'packages/core/src/runtime/__tests__/zz_kernelAB.test.ts';

function runTree(root, maxToolCalls) {
  const out = path.join(os.tmpdir(), `kernel-ab-${path.basename(root)}-${Date.now()}.json`);
  const dest = path.join(root, rel);
  fs.copyFileSync(path.join(here, 'scenarios.test.ts'), dest);
  try {
    execFileSync(path.join(current, 'node_modules/.bin/vitest'), ['run', rel, '--testTimeout=120000'], {
      cwd: root, stdio: 'inherit', env: { ...process.env, AB_OUT: out, AB_MAX_TOOL_CALLS: String(maxToolCalls) },
    });
  } catch { /* 结果文件里照样有每个场景 */ } finally { fs.rmSync(dest, { force: true }); }
  return JSON.parse(fs.readFileSync(out, 'utf8'));
}

const base = runTree(baseline, 9999);
const cur = runTree(current, 0);
const fmt = (r) => r ? `${r.correct ? '✓' : '✗'} req=${r.requests} w=${r.writes} nudge=${JSON.stringify(r.nudges)}${r.requestsAfterAbort != null ? ` afterAbort=${r.requestsAfterAbort}` : ''} end=${JSON.stringify(r.end)}` : '—';
let wins = 0, losses = 0;
for (const name of Object.keys({ ...base, ...cur })) {
  const b = base[name], c = cur[name];
  if (c?.correct && !b?.correct) wins++;
  if (b?.correct && !c?.correct) losses++;
  console.log(`\n${name}\n  基线: ${fmt(b)}\n  当前: ${fmt(c)}`);
}
const score = (s) => Object.values(s).filter((r) => r.correct).length;
console.log(`\n正确: 基线 ${score(base)}/${Object.keys(base).length} · 当前 ${score(cur)}/${Object.keys(cur).length} · 当前胜 ${wins} 负 ${losses}`);
process.exitCode = losses ? 1 : 0;
