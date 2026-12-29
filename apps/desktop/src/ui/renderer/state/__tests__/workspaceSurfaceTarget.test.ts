import { describe, it, expect, vi } from 'vitest';
import { manualSurfaceKey, workspaceSurfaceKey } from '../workspaceSurfaceTarget';

describe('workspace-only Surface navigation', () => {
  it.each(['files', 'git'])('routes %s to the same key the panel reads without creating a chat', async kind => {
    const create = vi.fn();
    for (const path of ['/work/repo', 'C:\\repo', '\\\\host\\share']) {
      expect(await manualSurfaceKey(kind,null,path,create)).toBe(workspaceSurfaceKey(null,path));
      expect(workspaceSurfaceKey(null,path)).toBe(path);
    }
    expect(await manualSurfaceKey(kind,null,null,create)).toBe('');
    expect(await manualSurfaceKey(kind,null,'__home__',create)).toBe('');
    expect(create).not.toHaveBeenCalled();
  });
  it('uses a real session first and preserves lazy creation for explicitly selected session tools', async () => {
    const create=vi.fn(async()=>({id:'created'}));
    expect(await manualSurfaceKey('git','active','/work',create)).toBe('active');
    expect(await manualSurfaceKey('agents',null,'/work',create)).toBe('created');
    expect(create).toHaveBeenCalledTimes(1);
  });
});
