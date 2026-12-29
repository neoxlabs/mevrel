import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import sharp from 'sharp';
import {
  isVideoFile,
  parseVideoAnchor,
  computeSampleTimestamps,
  readVideoContactSheet,
  formatVideoSheetSummary,
} from '../videoContactSheet.js';
import { createSmartReadTools } from '../../smart-read/tools.js';
import { IMAGE_RESULT_PREFIX, parseImageResultImages } from '../../image/imageProcessor.js';

const tmpDirPromise = fs.mkdtemp(path.join(os.tmpdir(), 'neox-vcs-test-'));

afterAll(async () => {
  const dir = await tmpDirPromise;
  await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe('videoContactSheet helpers', () => {
  it('detects common video extensions', () => {
    expect(isVideoFile('demo.mp4')).toBe(true);
    expect(isVideoFile('/a/b/CLIP.MOV')).toBe(true);
    expect(isVideoFile('screen.webm')).toBe(true);
    expect(isVideoFile('photo.png')).toBe(false);
    expect(isVideoFile('readme.md')).toBe(false);
    expect(isVideoFile('index.ts')).toBe(false);
  });

  it('parses video time anchors (#t=start-end, MM:SS, frames)', () => {
    expect(parseVideoAnchor('#t=10-25')).toEqual({ startSec: 10, endSec: 25, frames: undefined });
    expect(parseVideoAnchor('t=01:05-01:20&frames=12')).toEqual({ startSec: 65, endSec: 80, frames: 12 });
    expect(parseVideoAnchor('#t=8.5')).toEqual({ startSec: 7.5, endSec: 9.5, frames: undefined });
    expect(parseVideoAnchor('#L10-20')).toBeNull();
  });

  it('computes evenly spaced timestamps without EOF overshoot', () => {
    const ts = computeSampleTimestamps(0, 10, 6);
    expect(ts.length).toBe(6);
    expect(ts[0]).toBe(0);
    expect(ts[ts.length - 1]!).toBeLessThan(10);
    for (let i = 1; i < ts.length; i++) {
      expect(ts[i]!).toBeGreaterThan(ts[i - 1]!);
    }
  });
});

describe('readVideoContactSheet end-to-end with real ffmpeg', () => {
  it('extracts frames from a real MP4 into one timestamped contact sheet and works via readfile', async () => {
    const dir = await tmpDirPromise;
    const mp4 = path.join(dir, 'sample.mp4');
    // Generate a tiny real 4s synthetic colorbars MP4 via ffmpeg
    execFileSync('ffmpeg', [
      '-hide_banner', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=4:size=320x180:rate=10',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
      '-y', mp4,
    ], { timeout: 20_000 });

    const sheet = await readVideoContactSheet(mp4, { maxFrames: 6 });
    expect(sheet.frameCount).toBe(6);
    expect(sheet.columns).toBe(3);
    expect(sheet.rows).toBe(2);
    expect(sheet.metadata.durationSec).toBeGreaterThanOrEqual(3.5);
    expect(sheet.metadata.width).toBe(320);
    expect(sheet.metadata.height).toBe(180);

    const meta = await sharp(Buffer.from(sheet.base64, 'base64')).metadata();
    expect(meta.format).toBe('jpeg');
    expect(meta.width).toBe(sheet.sheetWidth);
    expect(meta.height).toBe(sheet.sheetHeight);

    const summary = formatVideoSheetSummary('sample.mp4', sheet);
    expect(summary).toContain('[Video Contact Sheet] sample.mp4');
    expect(summary).toContain('320×180');
    expect(summary).toContain('#1=00:00.0');

    // Verify zero-tool-bloat integration directly inside readfile with #t=1-3 zoom anchor
    const tools = createSmartReadTools(dir);
    const readfile = tools.find((t) => t.name === 'readfile')!;
    const out = String(await readfile.function({ path: mp4, anchor: '#t=1-3&frames=4' }, {} as any));
    expect(out.startsWith(IMAGE_RESULT_PREFIX)).toBe(true);
    const imgs = parseImageResultImages(out);
    expect(imgs).toHaveLength(1);
    expect(imgs![0]!.label).toContain('Contact Sheet');
    expect(out).toContain('00:01.0');
  });
});
