import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const runtime = readFileSync(resolve(HERE, '../../../runtime/agenticRuntime.ts'), 'utf8');
const orch = readFileSync(resolve(HERE, '../../../runtime/runtimeOrchestrator.ts'), 'utf8');

describe('agenticRuntime → RuntimeOrchestrator', () => {
  it('构造 orchestrator 时把 actionLog 传进去', () => {
    const i = runtime.indexOf('new RuntimeOrchestrator({');
    expect(i).toBeGreaterThan(-1);
    /* 只看构造调用的头部 —— 传参必须在这里, 不能靠别处补 */
    const head = runtime.slice(i, i + 1400);
    expect(head, 'new RuntimeOrchestrator({ ... }) 里必须有 actionLog').toMatch(/actionLog:\s*config\.actionLog/);
  });

  it('orchestrator 的 record 仍然是 optional-guard —— 所以上面那条是唯一的开关', () => {
    expect(orch).toMatch(/private actionLog\?: ActionLogService/);
    expect(orch).toMatch(/if \(this\.actionLog\)/);
    /* run_result 是会话摘要的唯一触发点, 它必须还在 */
    expect(orch).toMatch(/type: 'run_result'/);
  });
});
