import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import sharp from 'sharp';
import { readImageFile } from '../imageProcessor.js';

const tmpDirPromise = fs.mkdtemp(path.join(os.tmpdir(), 'neox-img-detail-'));

afterAll(async () => {
  const dir = await tmpDirPromise;
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('readImageFile detail levels & crop', () => {
  it('supports original (no 1568 downscale), high (resized), low (<=768), and normalized/pixel crop', async () => {
    const dir = await tmpDirPromise;
    const imgPath = path.join(dir, 'wide-ui.png');
    await sharp({
      create: { width: 2400, height: 1200, channels: 3, background: { r: 30, g: 60, b: 120 } },
    }).png().toFile(imgPath);

    const orig = await readImageFile(imgPath, { detail: 'original' });
    expect(orig.detail).toBe('original');
    expect(orig.width).toBe(2400);
    expect(orig.height).toBe(1200);
    expect(orig.wasResized).toBe(false);

    const high = await readImageFile(imgPath, { detail: 'high' });
    expect(high.width).toBeLessThanOrEqual(1568);
    expect(high.wasResized).toBe(true);

    const low = await readImageFile(imgPath, { detail: 'low' });
    expect(low.detail).toBe('low');
    expect(low.width).toBeLessThanOrEqual(768);
    expect(low.mediaType).toBe('image/jpeg');

    // Normalized crop (0..1)
    const normCrop = await readImageFile(imgPath, {
      detail: 'original',
      crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    });
    expect(normCrop.cropped).toBe(true);
    expect(normCrop.width).toBe(1200);
    expect(normCrop.height).toBe(600);

    // Pixel crop
    const pxCrop = await readImageFile(imgPath, {
      detail: 'original',
      crop: { x: 100, y: 50, width: 400, height: 300 },
    });
    expect(pxCrop.cropped).toBe(true);
    expect(pxCrop.width).toBe(400);
    expect(pxCrop.height).toBe(300);
  });
});
