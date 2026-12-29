import { describe, it, expect } from 'vitest';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { openSurfaceTool } from '../openSurfaceTool.js';

const call = async (args: any): Promise<any> => JSON.parse(await (openSurfaceTool as any).function(args));

describe('open_surface · 本地网页', () => {
  it('web + file:// → html 查看器, 文件源', async () => {
    const htmlPath = path.resolve('法律 QA', '报告 #1 & 2.html');
    const r = await call({ kind: 'web', source: { type: 'url', url: pathToFileURL(htmlPath).href } });
    expect(r.surface.kind).toBe('html');
    expect(r.surface.source).toEqual({ type: 'file', path: htmlPath });
  });

  it.runIf(process.platform === 'win32')('keeps the UNC server and share in a Windows file URL', async () => {
    const r = await call({ kind: 'web', source: { type: 'url', url: 'file://nas/share/%E6%B3%95%E5%BE%8B.html' } });
    expect(r.surface.source).toEqual({ type: 'file', path: path.win32.normalize('//nas/share/法律.html') });
  });

  it('http 链接照旧是 web', async () => {
    const r = await call({ kind: 'web', source: { type: 'url', url: 'http://localhost:5173/' } });
    expect(r.surface.kind).toBe('web');
    expect(r.surface.source).toMatchObject({ type: 'url', url: 'http://localhost:5173/' });
  });
});
