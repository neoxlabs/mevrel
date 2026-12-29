import { describe, expect, test } from 'vitest';
import { parseCommitOutput } from '../components/GitCommitCard';

describe('提交卡: 从 git commit 输出认提交', () => {
  test('普通提交: 分支 / 短哈希 / 说明 / 文件数 ±', () => {
    const out = '[main 33d80e6] feat(cart): total 支持折扣\n 3 files changed, 70 insertions(+), 6 deletions(-)\n create mode 100644 src/cart.test.js\n';
    expect(parseCommitOutput(out)).toEqual({ branch: 'main', hash: '33d80e6', message: 'feat(cart): total 支持折扣', files: 3, add: 70, del: 6 });
  });

  test('首个提交 (root-commit) 和只有新增', () => {
    const out = '[main (root-commit) e2e363d] 初始\n 1 file changed, 3 insertions(+)\n';
    expect(parseCommitOutput(out)).toMatchObject({ branch: 'main', hash: 'e2e363d', message: '初始', files: 1, add: 3, del: 0 });
  });

  test('不是提交输出 (nothing to commit / 普通命令) 不出卡', () => {
    expect(parseCommitOutput('On branch main\nnothing to commit, working tree clean\n')).toBeNull();
    expect(parseCommitOutput('v24.22.2')).toBeNull();
    expect(parseCommitOutput(undefined)).toBeNull();
  });
});
