import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { runLocalStorageGc, DEFAULT_RETENTION_DAYS } from '../localStorageGc.js';

describe('localStorageGc (30-day retention)', () => {
  let tmpRoot: string;
  let homeDir: string;
  let userDataDir: string;

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mevrel-gc-'));
    homeDir = path.join(tmpRoot, 'home');
    userDataDir = path.join(tmpRoot, 'userdata');
    fs.mkdirSync(path.join(homeDir, 'scratch', 'old-job'), { recursive: true });
    fs.mkdirSync(path.join(homeDir, 'scratch', 'recent-job'), { recursive: true });
    fs.mkdirSync(path.join(homeDir, 'checkpoints', 'old-cp'), { recursive: true });
    fs.mkdirSync(path.join(homeDir, 'models'), { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
  });

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('defaults to 30 days, removes expired scratch/checkpoints/legacy backups, preserves recent & core data', async () => {
    expect(DEFAULT_RETENTION_DAYS).toBe(30);
    const now = Date.now();
    const oldSec = (now - 35 * 86_400_000) / 1000;
    const recentSec = (now - 10 * 86_400_000) / 1000;

    const oldScratchFile = path.join(homeDir, 'scratch', 'old-job', 'dump.bin');
    const recentScratchFile = path.join(homeDir, 'scratch', 'recent-job', 'work.txt');
    const oldCpFile = path.join(homeDir, 'checkpoints', 'old-cp', 'pack');
    const modelFile = path.join(homeDir, 'models', 'keep.onnx');
    const activeDb = path.join(userDataDir, 'neox.db');
    const legacyBackup = path.join(userDataDir, 'neox-cli.db.encrypted.12345');

    for (const f of [oldScratchFile, recentScratchFile, oldCpFile, modelFile, activeDb, legacyBackup]) {
      fs.writeFileSync(f, 'x'.repeat(1024));
    }

    fs.utimesSync(oldScratchFile, oldSec, oldSec);
    fs.utimesSync(path.join(homeDir, 'scratch', 'old-job'), oldSec, oldSec);
    fs.utimesSync(recentScratchFile, recentSec, recentSec);
    fs.utimesSync(path.join(homeDir, 'scratch', 'recent-job'), recentSec, recentSec);
    fs.utimesSync(oldCpFile, oldSec, oldSec);
    fs.utimesSync(path.join(homeDir, 'checkpoints', 'old-cp'), oldSec, oldSec);
    fs.utimesSync(modelFile, oldSec, oldSec);
    fs.utimesSync(activeDb, oldSec, oldSec);
    fs.utimesSync(legacyBackup, oldSec, oldSec);

    const res = await runLocalStorageGc({ homeDir, userDataDir, nowMs: now });
    expect(res.skipped).toBeUndefined();
    expect(res.removedCount).toBe(3);
    expect(res.freedBytes).toBe(3072);

    expect(fs.existsSync(path.join(homeDir, 'scratch', 'old-job'))).toBe(false);
    expect(fs.existsSync(path.join(homeDir, 'checkpoints', 'old-cp'))).toBe(false);
    expect(fs.existsSync(legacyBackup)).toBe(false);

    expect(fs.existsSync(recentScratchFile)).toBe(true);
    expect(fs.existsSync(modelFile)).toBe(true);
    expect(fs.existsSync(activeDb)).toBe(true);

    // Second call within 24h skips cleanly
    const second = await runLocalStorageGc({ homeDir, userDataDir, nowMs: now + 60_000 });
    expect(second.skipped).toBe('recent');
  });

  it('keeps a directory if any nested file was modified within 30 days', async () => {
    const now = Date.now();
    const oldSec = (now - 40 * 86_400_000) / 1000;
    const recentSec = (now - 2 * 86_400_000) / 1000;

    const dir = path.join(homeDir, 'scratch', 'old-job');
    const nested = path.join(dir, 'fresh.txt');
    fs.writeFileSync(nested, 'still used');
    fs.utimesSync(dir, oldSec, oldSec);
    fs.utimesSync(nested, recentSec, recentSec);

    const res = await runLocalStorageGc({ homeDir, userDataDir, nowMs: now });
    expect(res.removedCount).toBe(0);
    expect(fs.existsSync(nested)).toBe(true);
  });
});
