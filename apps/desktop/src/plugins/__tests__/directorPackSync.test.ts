import { describe, it, expect } from 'vitest';
import { toolPackRegistry } from '@mevrel/core/tools/packs/toolPack.js';
import { registerAgentSettingsPack } from '../pluginIntegration.js';

/* 回归: ToolTreeEngine.hydrateDynamicPacks 只收同步返回的工具。director 包原来是 async createTools,
 * 整包被跳过 —— director_lineup / review / merge / sessions 在真会话里模型一直拿不到, 单测却全绿。 */
describe('Director 工具包必须同步给出工具', () => {
  it('director 与 agent 设置两个包: createTools 返回数组, 工具名对得上', () => {
    registerAgentSettingsPack();
    for (const id of ['director', 'director-agent-settings']) {
      const pack = toolPackRegistry.get(id);
      expect(pack, id).toBeTruthy();
      const created = pack!.createTools!();
      expect(Array.isArray(created), `${id} createTools 不能是 async`).toBe(true);
      expect((created as Array<{ name: string }>).map((t) => t.name).sort()).toEqual([...pack!.toolNames].sort());
    }
  });
});
