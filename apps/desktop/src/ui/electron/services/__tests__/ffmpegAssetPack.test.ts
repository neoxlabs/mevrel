import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ASSET_PACKS,
  PACK_REVISION,
  getInstalledFfmpegPath,
  isPackAvailable,
} from '../assetPackService.js';
import { ensureFfmpeg, registerFfmpegEnsurer } from '@mevrel/core';

describe('ffmpeg cloud asset pack', () => {
  const prevUserData = process.env.NEOX_USER_DATA_DIR;
  const prevFfmpeg = process.env.NEOX_FFMPEG_PATH;
  const dirs: string[] = [];

  afterEach(() => {
    if (prevUserData === undefined) delete process.env.NEOX_USER_DATA_DIR;
    else process.env.NEOX_USER_DATA_DIR = prevUserData;
    if (prevFfmpeg === undefined) delete process.env.NEOX_FFMPEG_PATH;
    else process.env.NEOX_FFMPEG_PATH = prevFfmpeg;
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });

  it('declares ffmpeg pack for all desktop platforms with valid sha256 checksums', () => {
    const spec = ASSET_PACKS.find((p) => p.id === 'ffmpeg');
    expect(spec).toBeDefined();
    expect(isPackAvailable('ffmpeg')).toBe(true);
    for (const key of ['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64']) {
      const plat = spec?.platforms[key];
      expect(plat, `missing platform ${key}`).toBeDefined();
      expect(plat?.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(plat?.sizeBytes).toBeGreaterThan(20 * 1024 * 1024);
    }
  });

  it('resolves installed ffmpeg binary from NEOX_USER_DATA_DIR/packs/ffmpeg', () => {
    const root = mkdtempSync(join(tmpdir(), 'neox-ffmpeg-pack-'));
    dirs.push(root);
    process.env.NEOX_USER_DATA_DIR = root;

    expect(getInstalledFfmpegPath()).toBeNull();

    const packRoot = join(root, 'packs', 'ffmpeg');
    const binDir = join(packRoot, 'bin');
    mkdirSync(binDir, { recursive: true });
    const binName = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    const binPath = join(binDir, binName);
    writeFileSync(binPath, 'stub-binary');
    writeFileSync(
      join(packRoot, '.installed.json'),
      JSON.stringify({
        revision: PACK_REVISION,
        sha256: '0'.repeat(64),
        platform: `${process.platform}-${process.arch}`,
        installedAt: Date.now(),
      }),
    );

    expect(getInstalledFfmpegPath()).toBe(binPath);
  });

  it('invokes registered on-demand ensurer hook when local ffmpeg is absent', async () => {
    const root = mkdtempSync(join(tmpdir(), 'neox-ffmpeg-hook-'));
    dirs.push(root);
    const fakeBin = join(root, 'ffmpeg');
    writeFileSync(fakeBin, '#!/bin/sh\necho ok\n');

    delete process.env.NEOX_FFMPEG_PATH;
    const origPath = process.env.PATH;
    process.env.PATH = '';
    const unregister = registerFfmpegEnsurer(async () => fakeBin);
    try {
      const resolved = await ensureFfmpeg();
      expect(resolved).toBe(fakeBin);
      expect(process.env.NEOX_FFMPEG_PATH).toBe(fakeBin);
    } finally {
      unregister();
      process.env.PATH = origPath;
    }
  });
});
