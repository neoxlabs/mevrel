#!/usr/bin/env node
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/* 不能用 URL.pathname: Windows 上是 /E:/x, 再 join 成 E:\E:\x (4.4.0 win 出包卡在这) */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const RENDERER = join(ROOT, 'apps/desktop/src/ui/renderer');
const CLAY = join(RENDERER, 'media/clay');
const SCALE = 3;

const USAGES = [
  /* 设置页标题图: clay-studio.css .nx-page-title::before 64×64 */
  { name: '设置页标题图', pattern: /--set-art:\s*url\(['"]?[^)'"]*media\/clay\/([a-z0-9-]+\.webp)/g, display: 64 },
];

/* webp 宽高 (VP8 / VP8L / VP8X) */
function webpSize(file) {
  const b = readFileSync(file);
  const fourcc = b.toString('ascii', 12, 16);
  if (fourcc === 'VP8X') return [1 + b.readUIntLE(24, 3), 1 + b.readUIntLE(27, 3)];
  if (fourcc === 'VP8L') { const v = b.readUInt32LE(21); return [1 + (v & 0x3fff), 1 + ((v >> 14) & 0x3fff)]; }
  if (fourcc === 'VP8 ') return [b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff];
  throw new Error(`不认识的 webp: ${file}`);
}

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules') continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out); else if (p.endsWith('.css')) out.push(p);
  }
  return out;
}

const bad = [];
const seen = new Set();
for (const css of walk(RENDERER)) {
  const text = readFileSync(css, 'utf8');
  for (const u of USAGES) {
    for (const m of text.matchAll(u.pattern)) {
      const key = `${u.name}:${m[1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const [w, h] = webpSize(join(CLAY, m[1]));
      const need = u.display * SCALE;
      if (Math.min(w, h) < need) bad.push(`  ${m[1]}  ${w}×${h}, ${u.name}显示 ${u.display}px, 原图要 ≥ ${need}  (${relative(ROOT, css)})`);
    }
  }
}

if (bad.length) {
  console.error(`[clay-res] ✗ 陶土图分辨率不够 (原图边长要 ≥ 显示尺寸 × ${SCALE}):\n${bad.join('\n')}`);
  console.error('  怎么办: 拿原图当风格锚重新出高清 (A6 gpt-image-2.5), 去白底后按原构图放进更大的画布。');
  process.exit(1);
}
console.log(`[clay-res] ✓ ${seen.size} 处陶土图分辨率够`);
