import { describe, expect, it } from 'vitest';
import { normalizeLooseHeadings } from '../normalizeLooseLists';

describe('normalizeLooseHeadings', () => {
  it('补上标题漏掉的空格', () => {
    expect(normalizeLooseHeadings('##总结\n正文')).toBe('## 总结\n正文');
    expect(normalizeLooseHeadings('###Step one')).toBe('### Step one');
  });

  it('行首工单号不是标题 (12-15 KYDev 实拍)', () => {
    const raw = '#3015 已验证通过：三档宽度均无横向溢出。接下来做 #3016 的功能演示板块。';
    expect(normalizeLooseHeadings(raw)).toBe(raw);
    expect(normalizeLooseHeadings('#12')).toBe('#12');
  });

  it('围栏代码块里一概不动', () => {
    const raw = '```bash\n#!/bin/bash\n#注释\n```\n##标题';
    expect(normalizeLooseHeadings(raw)).toBe('```bash\n#!/bin/bash\n#注释\n```\n## 标题');
  });

  it('已有空格 / 只有 # 的行原样', () => {
    expect(normalizeLooseHeadings('## 标题')).toBe('## 标题');
    expect(normalizeLooseHeadings('######')).toBe('######');
  });
});
