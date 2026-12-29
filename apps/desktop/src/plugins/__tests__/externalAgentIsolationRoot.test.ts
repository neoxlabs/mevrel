import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isolationRoot, rewriteRepoPaths } from '../externalAgent/runner.js';

let repo = '';
let plain = '';

beforeAll(() => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'iso-'));
  repo = path.join(base, 'repo');
  plain = path.join(base, 'plain');
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  fs.mkdirSync(plain);
  fs.writeFileSync(path.join(repo, 'src', 'calc.py'), 'x = 1\n');
  execFileSync('git', ['init', '-q', repo]);
});
afterAll(() => { fs.rmSync(path.dirname(repo), { recursive: true, force: true }); });

describe('isolationRoot', () => {
  it('session dir that is a repo wins', () => {
    expect(fs.realpathSync(isolationRoot(repo, 'anything'))).toBe(fs.realpathSync(repo));
  });

  it('non-repo session dir: uses the repo named in the task (file path inside it)', () => {
    const r = isolationRoot(plain, `修 ${path.join(repo, 'src', 'calc.py')} 里的 bug。`);
    expect(fs.realpathSync(r)).toBe(fs.realpathSync(repo));
  });

  it('Chinese punctuation around the path does not break it', () => {
    const r = isolationRoot(plain, `仓库路径：${repo}（这是一个 git 仓库）`);
    expect(fs.realpathSync(r)).toBe(fs.realpathSync(repo));
  });

  it('nothing usable → falls back to the session dir', () => {
    expect(isolationRoot(plain, '写个脚本 /nope/not/here')).toBe(plain);
  });
});

describe('rewriteRepoPaths', () => {
  it('replaces both /tmp and /private/tmp spellings with the copy', () => {
    const out = rewriteRepoPaths('改 /tmp/r/calc.py 和 /private/tmp/r/x.py', '/private/tmp/r', '/w/copy');
    expect(out).toBe('改 /w/copy/calc.py 和 /w/copy/x.py');
  });

  it('only replaces whole path segments, not a sibling sharing the prefix', () => {
    const out = rewriteRepoPaths('看 /x/demo/ProjectCloud/b.ts, 改 /x/demo/Project/a.ts 和 `/x/demo/Project`。在 /x/demo/Project.', '/x/demo/Project', '/w/copy');
    expect(out).toBe('看 /x/demo/ProjectCloud/b.ts, 改 /w/copy/a.ts 和 `/w/copy`。在 /w/copy.');
  });
});
