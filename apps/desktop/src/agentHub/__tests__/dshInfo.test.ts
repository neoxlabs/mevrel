import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { countPatchEntries, dshInfo, findDefaultModel } from '../dshInfo.js';

const BUNDLE = `# == @deepseek-ai/dsh-base
- id: agent
  name: '@deepseek-ai/dsh-agent'
- id: agent-default-model
  name: '@deepseek-ai/dsh-agent-default-model'
  config:
    provider: deepseek-official
    model: deepseek-flash
- id: jobs
  name: '@deepseek-ai/dsh-jobs-local'
`;

describe('dshInfo (L-09)', () => {
  it('findDefaultModel: 只认 agent-default-model 那一块; 下一个 id 就停', () => {
    expect(findDefaultModel(BUNDLE)).toEqual({ provider: 'deepseek-official', model: 'deepseek-flash' });
    expect(findDefaultModel('- id: jobs\n  config:\n    model: nope\n')).toBeNull();
  });
  it('countPatchEntries: [] / 只有注释 = 0; 数顶层「- 」', () => {
    expect(countPatchEntries('# hi\n# there\n[]\n')).toBe(0);
    expect(countPatchEntries('- id: a\n  disabled: true\n- id: b\n')).toBe(2);
  });
  it('dshInfo: 用户层改了默认模型就用用户层的; 密钥打码; 数 profile / 会话; 没装 → 空', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-'));
    fs.mkdirSync(path.join(home, 'profiles', 'headless'), { recursive: true });
    fs.mkdirSync(path.join(home, 'profiles', 'web'));
    fs.mkdirSync(path.join(home, 'profiles', 'node_modules', '@deepseek-ai', 'dsh-base'), { recursive: true });
    fs.writeFileSync(path.join(home, 'profiles', 'node_modules', '@deepseek-ai', 'dsh-base', 'cordis.patch.yml'), BUNDLE);
    fs.writeFileSync(path.join(home, 'profiles', 'headless', 'cordis.patch.yml'), '# mine\n[]\n');
    fs.mkdirSync(path.join(home, 'sessions'));
    fs.writeFileSync(path.join(home, 'sessions', 's1.jsonl'), '');
    expect(dshInfo(home)).toMatchObject({ profiles: ['headless', 'web'], defaultModel: { provider: 'deepseek-official', model: 'deepseek-flash', from: 'bundle' }, userPatch: { entries: 0 }, sessions: 1 });
    fs.writeFileSync(path.join(home, 'profiles', 'headless', 'cordis.patch.yml'), '- id: agent-default-model\n  config:\n    provider: a6\n    model: deepseek-v4.1-flash\n    apiKey: sk-secret-123456789\n');
    const i = dshInfo(home);
    expect(i.defaultModel).toEqual({ provider: 'a6', model: 'deepseek-v4.1-flash', from: 'user' });
    expect(i.userPatch?.raw).not.toContain('sk-secret-123456789');
    expect(dshInfo(path.join(home, 'nope'))).toMatchObject({ profiles: [], defaultModel: null, userPatch: null, sessions: 0 });
  });
});
