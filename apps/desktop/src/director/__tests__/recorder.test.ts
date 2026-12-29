import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { recordingEnabled, startRecorder } from '../recorder.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nx-rec-'));

describe('录像 (M-03)', () => {
  it('默认关; 环境变量或设置文件打开', () => {
    const d = tmp();
    const sf = path.join(d, 'settings.json');
    expect(recordingEnabled({}, sf)).toBe(false);
    expect(recordingEnabled({ NEOX_DIRECTOR_RECORD: '1' }, sf)).toBe(true);
    fs.writeFileSync(sf, JSON.stringify({ record: true }));
    expect(recordingEnabled({}, sf)).toBe(true);
  });
  it('关着什么都不写; 开着落一份抹过密钥的 ndjson, 头一行是注释', () => {
    const d = tmp();
    const off = startRecorder('codex', 'codex-json', { enabled: false, dir: d });
    off.onRawLine('{"a":1}');
    expect(off.close()).toBeNull();
    const key = `sk-proj-${'b'.repeat(40)}`;
    const r = startRecorder('codex', 'codex-json', { enabled: true, dir: d, now: 0 });
    r.onRawLine('{"type":"thread.started","thread_id":"t1"}');
    r.onRawLine(JSON.stringify({ text: `key ${key}` }));
    const file = r.close({ ok: true, cliVersion: 'codex-cli 0.144.5' })!;
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
    expect(lines[0]).toMatch(/^# \{"agentId":"codex","streamFormat":"codex-json","ok":true/);
    expect(lines).toHaveLength(3);
    expect(lines.join('\n')).not.toContain(key);
    if (process.platform !== 'win32') expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
  it('没输出不留空文件', () => {
    const d = tmp();
    expect(startRecorder('agy', 'agy-stream-json', { enabled: true, dir: d }).close()).toBeNull();
    expect(fs.readdirSync(d)).toEqual([]);
  });
});
