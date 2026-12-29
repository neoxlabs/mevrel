import { describe, it, expect, afterEach } from 'vitest';
import { toolPackRegistry } from '@mevrel/core/tools/packs/toolPack.js';
import { listSections } from '@mevrel/core/runtime/prompts/sectionRegistry.js';
import { DIRECTOR_PACK_ID, syncDirectorPack } from '../../../../desktop/src/director/directorPack.js';

describe('CLI 会话里的 Director 工具包 (K-04)', () => {
  afterEach(() => { toolPackRegistry.unregister(DIRECTOR_PACK_ID); });

  it('开着: 登记 director 包, 工具同步造得出来 (异步的会被工具树跳过), director_lineup 在里面', () => {
    syncDirectorPack({ enabled: true, getCwd: () => process.cwd() });
    const pack = toolPackRegistry.get(DIRECTOR_PACK_ID);
    expect(pack?.modes).toEqual(['code']);
    const tools = pack!.createTools!();
    expect(Array.isArray(tools)).toBe(true);
    expect((tools as Array<{ name: string }>).map((t) => t.name)).toContain('director_lineup');
    expect(toolPackRegistry.findPackForTool('director_lineup')?.id).toBe(DIRECTOR_PACK_ID);
  });

  it('关了: 撤掉包; 「大活先排阵容」那段提示词照样登记着 (每轮现读开关)', () => {
    syncDirectorPack({ enabled: true, getCwd: () => process.cwd() });
    syncDirectorPack({ enabled: false });
    expect(toolPackRegistry.get(DIRECTOR_PACK_ID)).toBeUndefined();
    expect(listSections().some((s) => s.name === 'director')).toBe(true);
  });

  it('重复同步不重复登记', () => {
    syncDirectorPack({ enabled: true, getCwd: () => process.cwd() });
    const first = toolPackRegistry.get(DIRECTOR_PACK_ID);
    syncDirectorPack({ enabled: true, getCwd: () => process.cwd() });
    expect(toolPackRegistry.get(DIRECTOR_PACK_ID)).toBe(first);
  });
});
