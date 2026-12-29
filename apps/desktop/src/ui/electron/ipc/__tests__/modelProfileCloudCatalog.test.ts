import { beforeEach, describe, expect, it, vi } from 'vitest';
import { registerModelProfileIpcHandlers } from '../modelProfileHandlers.js';

const { config, routes, save, resolve } = vi.hoisted(() => ({
  config: { providers: {}, toolsetOverridesByModel: {} } as any,
  routes: new Map<string, (...args: any[]) => Promise<any>>(),
  save: vi.fn(),
  resolve: vi.fn(({ model, protocol }: { model: string; protocol: string }) => ({
    id: protocol + '/' + model, sourceProfileIds: ['base'], toolset: { disabledTools: ['from-profile'] },
  })),
}));
vi.mock('../ipcMainBridged.js', () => ({ ipcMain: { handle: (key: string, handler: any) => routes.set(key, handler) } }));
vi.mock('@mevrel/platform/utils/config.js', () => ({ loadConfig: () => config, saveConfig: save }));
vi.mock('@mevrel/kernel/profiles/index.js', () => ({ resolveBuiltinModelProfile: resolve }));
vi.mock('@mevrel/core/tools/runtimeTools.js', () => ({ ALL_TOOLS: [] }));

registerModelProfileIpcHandlers();
const list = (...args: any[]) => routes.get('model-profile:get-all')!(undefined, ...args);
const model = (name: string, providerId = 'neox-cloud') => ({ providerId, name, maxTokens: 8192 });

beforeEach(() => {
  config.providers = {}; config.toolsetOverridesByModel = {};
  save.mockClear(); resolve.mockClear();
});

describe('subscription catalog in Model Adaptation', () => {
  it('a pure subscriber sees the allowed chat model even without any local provider frame; details use its real protocol', async () => {
    const ds = model('deepseek-v4-flash');
    config.toolsetOverridesByModel[ds.name] = [];
    const [row] = await list([ds]);
    expect(row).toMatchObject({ providerId: 'neox-cloud', model: ds.name, maxTokens: 8192, disabledTools: [], builtinDisabledTools: ['from-profile'] });
    const detail = await routes.get('model-profile:resolve')!(undefined, { model: row.model, providerId: row.providerId });
    expect(detail).toMatchObject({ success: true, profileId: row.profileId });
    expect(resolve).toHaveBeenLastCalledWith({ protocol: 'openai', model: ds.name, baseUrl: '' });
    expect(config.providers).toEqual({});
    expect(save).not.toHaveBeenCalled();
  });

  it('keeps cloud, PAYG, and local identities separate, deduplicates rows, and ignores stale frame models', async () => {
    config.providers = {
      'neox-cloud': { name: 'Neox Cloud', models: [{ name: 'old-removed' }] },
      local: { name: 'Local', protocol: 'anthropic', models: [{ name: 'shared' }] },
    };
    const rows = await list([model('shared'), model('shared'), model('shared','neox-cloud-payg'), model('do-not-inject','local')]);
    expect(rows.map((r: any) => [r.providerId, r.model])).toEqual([
      ['neox-cloud','shared'], ['neox-cloud-payg','shared'], ['local','shared'],
    ]);
    expect(rows[0].providerName).not.toEqual(rows[1].providerName);
    expect(rows[2].profileId).toBe('anthropic/shared');
  });

  it('a new same-sized catalog replaces the old one; signed-out calls never reuse previously passed models', async () => {
    expect((await list([model('old')]))[0].model).toBe('old');
    expect((await list([model('new')])).map((r: any) => r.model)).toEqual(['new']);
    expect(await list()).toEqual([]);
  });
});
