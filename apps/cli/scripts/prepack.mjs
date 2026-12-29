#!/usr/bin/env node
import { existsSync, chmodSync, statSync } from 'fs';
import { resolve, join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const cliRoot = resolve(__dirname, '..');                // apps/cli/
const cliDist = join(cliRoot, 'dist');

function need(path, hint) {
  if (!existsSync(path)) {
    console.error(`❌ prepack missing: ${path}`);
    console.error(`   ${hint}`);
    process.exit(1);
  }
}

need(join(cliDist, 'cli', 'main.js'), 'Run `npm run build` at repo root first (tsup builds CLI bundle).');
need(join(cliDist, 'server', 'main.js'), 'Run `npm run build` at repo root first (server bundle missing).');
need(join(cliDist, 'vendor'), 'tsup onSuccess 应已拷贝 dist/vendor (Ink fork)。重跑 `npm run build`。');

// bin executable
const mainJs = join(cliDist, 'cli', 'main.js');
chmodSync(mainJs, 0o755);
console.log('✓ chmod +x dist/cli/main.js');

console.log('\n📦 apps/cli/dist/ ready for npm publish');
