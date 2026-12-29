import { describe, it, expect, afterEach } from 'vitest';
import { existsSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname } from 'node:path';
import { shotsDir } from '../../computer/shotStore.js';
import { persistBrowserPreviewShot, hasImageMagic } from '../browserPreviewShot.js';

const created: string[] = [];

afterEach(() => {
  while (created.length > 0) {
    const p = created.pop()!;
    try { if (existsSync(p)) unlinkSync(p); } catch { /* ignore */ }
  }
});

describe('persistBrowserPreviewShot', () => {
  it('ignores non-image base64 payloads and writes nothing', async () => {
    const dummy = Buffer.from('not-an-image-at-all').toString('base64');
    expect(hasImageMagic(Buffer.from(dummy, 'base64'))).toBeNull();
    const out = await persistBrowserPreviewShot([{ base64: dummy, mediaType: 'image/jpeg' }]);
    expect(out).toBeUndefined();
  });

  it('persists valid JPEG buffer into shotsDir with .jpg extension', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);
    const out = await persistBrowserPreviewShot([{ base64: jpeg.toString('base64'), mediaType: 'image/jpeg' }]);
    expect(out).toBeDefined();
    created.push(out!);
    expect(dirname(out!)).toBe(shotsDir());
    expect(out!.endsWith('.jpg')).toBe(true);
    expect(existsSync(out!)).toBe(true);
    expect(readFileSync(out!).equals(jpeg)).toBe(true);
  });

  it('persists valid PNG buffer into shotsDir with .png extension', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x00]);
    const out = await persistBrowserPreviewShot([{ base64: png.toString('base64'), mediaType: 'image/png' }]);
    expect(out).toBeDefined();
    created.push(out!);
    expect(dirname(out!)).toBe(shotsDir());
    expect(out!.endsWith('.png')).toBe(true);
    expect(existsSync(out!)).toBe(true);
    expect(readFileSync(out!).equals(png)).toBe(true);
  });
});
