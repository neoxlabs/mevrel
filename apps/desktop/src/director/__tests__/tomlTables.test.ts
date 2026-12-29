import { describe, it, expect } from 'vitest';
import { deleteTable, findTable, readTableKey, setTableKey } from '../tomlTables.js';

const CFG = [
  'model = "gpt-6"',
  'base_instructions = """',
  '[mcp_servers.fake] not a header',
  '"""',
  '',
  '[mcp_servers.docs]',
  'command = "npx"',
  'args = ["-y", "docs-mcp"]',
  '',
  '[mcp_servers.docs.env]',
  'TOKEN = "secret"',
  '',
  '[mcp_servers.other]',
  'url = "https://x"',
  '',
].join('\n');

describe('tomlTables', () => {
  it('找表: 多行字符串里的 [..] 不算; 子表算它的', () => {
    const t = findTable(CFG.split('\n'), 'mcp_servers.docs')!;
    expect(t.start).toBe(5);
    expect(t.bodyEnd).toBe(9);
    expect(t.end).toBe(11);
    expect(findTable(CFG.split('\n'), 'mcp_servers.fake')).toBeNull();
  });
  it('设键: 已有改值 / 没有插在本表末尾 / 布尔不带引号; 别的行不动', () => {
    const a = setTableKey(CFG, 'mcp_servers.docs', 'enabled', 'false', 'bool');
    expect(a.split('\n')[8]).toBe('enabled = false');
    expect(readTableKey(a, 'mcp_servers.docs', 'enabled')).toBe('false');
    const b = setTableKey(a, 'mcp_servers.docs', 'enabled', 'true', 'bool');
    expect(b.split('\n').filter((l) => l.startsWith('enabled')).length).toBe(1);
    expect(b.replace('enabled = true\n', '')).toBe(CFG);
  });
  it('删表连子表一起删, 别的表原样; 返回删掉的原文', () => {
    const r = deleteTable(CFG, 'mcp_servers.docs');
    expect(r.text).not.toContain('docs');
    expect(r.text).toContain('[mcp_servers.other]');
    expect(r.removed).toContain('TOKEN = "secret"');
  });
  it('表不存在时设值 = 末尾新建', () => {
    expect(setTableKey('model = "x"\n', 'model_providers.a6', 'base_url', 'https://a6')).toBe('model = "x"\n\n[model_providers.a6]\nbase_url = "https://a6"\n');
  });
});
