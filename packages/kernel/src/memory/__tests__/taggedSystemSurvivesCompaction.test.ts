import { describe, it, expect } from 'vitest';
import { ShortTermMemory } from '../shortterm.js';

describe('打标 system 消息 vs 压缩', () => {
  function makeMemory(): ShortTermMemory {
    const mem = new ShortTermMemory();
    mem.add({ role: 'system', content: '你是 Neox' });
    mem.upsertSystemTagged('dynamic_context', '## 模块上下文: src-renderer\n渲染层规矩若干');
    mem.add({ role: 'user', content: '改一下 Foo.vue' });
    mem.add({ role: 'assistant', content: '好' });
    return mem;
  }

  it('压缩改写 memory 之后, 同 tag 仍然是原地更新而不是追加', () => {
    const mem = makeMemory();
    const before = mem.getAll().filter(m => m.role === 'system').length;
    expect(before).toBe(2);

    /* 模拟压缩: 取走 → 改写 → 写回 (compressContextWindow 就是这么干的) */
    const rewritten = mem.getMessagesForLLM();
    mem.setMessages(rewritten);

    /* 注入器再来一次 (用户又碰了同一个模块的文件) */
    mem.upsertSystemTagged('dynamic_context', '## 模块上下文: src-renderer\n渲染层规矩若干 + 新增一条');

    const systems = mem.getAll().filter(m => m.role === 'system');
    expect(systems.length).toBe(2);                       // 不许变 3 条
    expect(systems.filter(m => String(m.content).includes('模块上下文')).length).toBe(1);
    expect(String(systems[1]!.content)).toContain('新增一条');   // 且确实更新了
  });

  it('反复压缩 + 注入不会让 system 段无限膨胀', () => {
    const mem = makeMemory();
    for (let i = 0; i < 5; i++) {
      mem.setMessages(mem.getMessagesForLLM());
      mem.upsertSystemTagged('dynamic_context', `## 模块上下文: src-renderer\n第 ${i} 版`);
    }
    const systems = mem.getAll().filter(m => m.role === 'system');
    expect(systems.length).toBe(2);
    expect(String(systems.find(m => String(m.content).includes('模块上下文'))!.content)).toContain('第 4 版');
  });

  it('removeSystemTagged 在压缩之后依然找得到目标', () => {
    const mem = makeMemory();
    mem.setMessages(mem.getMessagesForLLM());
    mem.removeSystemTagged('dynamic_context');
    expect(mem.getAll().filter(m => String(m.content).includes('模块上下文')).length).toBe(0);
  });
});
