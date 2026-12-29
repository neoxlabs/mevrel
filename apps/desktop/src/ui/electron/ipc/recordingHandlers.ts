/**
 * 会议录音落盘 (11-17 起, 11-25 改成通用的会议录音, 不再绑案件)。
 *
 * 渲染端边录边推 16kHz 单声道 16-bit PCM, 这里边收边追加写 WAV —— 录到哪写到哪, 窗口崩了已录的也在盘上;
 * 结束时补文件头里的长度。一小时约 115MB, 不走 surface:write-file (8MB 上限、整段 base64)。
 *
 *   recording:open  ({ sessionId?, dir? })       → { ok, id, path }   指定的文件夹 → 这条会话的任务文件夹 → ~/Neox/Recordings/
 *   recording:append (id, Uint8Array)            fire-and-forget
 *   recording:close (id, { captions?, marks? })  → { ok, path, bytes, seconds, notesPath? }
 *     captions / marks 写成旁边的「<录音名>.现场记录.md」: 现场实时字幕 (带时间) + 用户标的重点, 转写和整理纪要时一起用
 */
import { closeSync, existsSync, fstatSync, mkdirSync, openSync, statSync, writeFileSync, writeSync } from 'node:fs';
import path from 'node:path';
import { ipcMain } from './ipcMainBridged.js';
import { getDatabase } from '@mevrel/platform/platform/database.js';
import { getNeoxUserRoot } from '@mevrel/core/runtime/modeHome.js';

const RATE = 16000;
const open = new Map<string, { fd: number; path: string; bytes: number }>();
let seq = 0;

function wavHeader(dataBytes: number): Buffer {
  const b = Buffer.alloc(44);
  b.write('RIFF', 0); b.writeUInt32LE(36 + dataBytes, 4); b.write('WAVE', 8);
  b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24); b.writeUInt32LE(RATE * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(dataBytes, 40);
  return b;
}

const stamp = (d = new Date()) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}-${String(d.getHours()).padStart(2, '0')}${String(d.getMinutes()).padStart(2, '0')}`;
const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** 没有更具体的去处时, 录音放在产出物根下的 Recordings (商业版 ~/Neox/Recordings, 开源版 ~/Mevrel Open/Recordings) */
export function defaultRecordingsDir(): string {
  return path.join(getNeoxUserRoot(), 'Recordings');
}

/** 放哪: 界面指定的文件夹 (当前项目) → 这条会话已开工的任务文件夹 → 默认录音目录 */
function recordingDir(sessionId?: string, dir?: string): string {
  if (dir) {
    let ok = false;
    try { ok = existsSync(dir) && statSync(dir).isDirectory(); } catch { /* 读不了按不可用 */ }
    if (!ok) throw new Error('所选文件夹不可用，请重新选择后录音。');
    return dir;
  }
  let taskDir: string | null = null;
  try { taskDir = sessionId ? getDatabase().getSessionTaskDir(sessionId) : null; } catch { /* 没有库 (测试) */ }
  const t = taskDir?.replace(/[\\/]$/, '');
  if (t && existsSync(t)) return t;

  return defaultRecordingsDir();
}

const AUDIO_EXT = /\.(wav|m4a|mp3|aac|amr|flac|ogg|opus|webm)$/i;
/** 录音台自己写出来的文件 (会议录音-时间.wav; 老版本叫会见录音-) —— 历史列表只问、只删这些, 不碰别的音频 */
function isOwnRecording(p: string): boolean {
  return AUDIO_EXT.test(p) && /^(会议录音|会见录音)-\d{8}-\d{4}/.test(path.basename(p));
}

export interface RecordingNotes {
  captions?: Array<{ at: number; text: string }>;
  marks?: Array<{ at: number; note?: string }>;
  title?: string;
}

export function formatRecordingNotes(name: string, seconds: number, notes: RecordingNotes): string {
  const marks = (notes.marks ?? []).slice().sort((a, b) => a.at - b.at);
  const caps = notes.captions ?? [];
  return [
    `# ${name} · 现场记录`,
    '',
    /* 只录音 (没开实时字幕) 时不写字幕那一节, 也不说「现场实时字幕」 */
    caps.length ? `时长 ${clock(seconds)} · 含现场实时字幕 (按当时点的说话人标注, 正式文字稿以转写稿为准)` : `时长 ${clock(seconds)}`,
    '',
    '## 标记的重点',
    '',
    ...(marks.length ? marks.map((m, i) => `- \`${clock(m.at)}\` ${m.note?.trim() || `第 ${i + 1} 处重点 (前后内容以转写稿为准)`}`) : ['(没有标记)']),
    '',
    ...(caps.length ? ['## 现场字幕', '', ...caps.map((c) => `\`${clock(c.at)}\` ${c.text}`), ''] : []),
  ].join('\n');
}

export function registerRecordingIpcHandlers(): void {
  ipcMain.handle('recording:mic-access', async () => {
    const { systemPreferences } = await import('electron');
    if (process.platform !== 'darwin' && process.platform !== 'win32') return { status: 'granted' };
    if (process.argv.includes('--use-fake-device-for-media-stream')) return { status: 'granted', platform: process.platform };
    let status = systemPreferences.getMediaAccessStatus('microphone');
    if (status === 'not-determined' && process.platform === 'darwin') {
      status = (await systemPreferences.askForMediaAccess('microphone')) ? 'granted' : 'denied';
    }
    return { status, platform: process.platform };
  });
  /* 直接打开系统的麦克风隐私页, 不让用户自己找 */
  ipcMain.handle('recording:open-mic-settings', async () => {
    const { shell } = await import('electron');
    const url = process.platform === 'darwin' ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
      : process.platform === 'win32' ? 'ms-settings:privacy-microphone' : '';
    if (!url) return { ok: false };
    await shell.openExternal(url);
    return { ok: true };
  });
  ipcMain.handle('recording:open', async (_e, where?: { sessionId?: string; dir?: string }) => {
    try {
      const dir = recordingDir(typeof where?.sessionId === 'string' ? where.sessionId : undefined, typeof where?.dir === 'string' ? where.dir : undefined);
      mkdirSync(dir, { recursive: true });
      let file = path.join(dir, `会议录音-${stamp()}.wav`);
      for (let i = 2; existsSync(file); i++) file = path.join(dir, `会议录音-${stamp()}-${i}.wav`);
      const fd = openSync(file, 'w');
      writeSync(fd, wavHeader(0));
      const id = `rec-${Date.now()}-${++seq}`;
      open.set(id, { fd, path: file, bytes: 0 });
      return { ok: true, id, path: file };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  });

  ipcMain.on('recording:append', (_e, id: string, chunk: Uint8Array | ArrayBuffer) => {
    const r = open.get(id);
    if (!r || !chunk) return;
    const buf = Buffer.from(chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : chunk);
    try { writeSync(r.fd, buf); r.bytes += buf.length; } catch { /* 盘满等: close 时如实报字节数 */ }
  });

  ipcMain.handle('recording:exists', async (_e, paths: unknown) => {
    const list = Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string').slice(0, 100) : [];
    return { ok: true, exists: list.map((p) => isOwnRecording(p) && existsSync(p)) };
  });
  ipcMain.handle('recording:trash', async (_e, filePath: unknown) => {
    try {
      const p = typeof filePath === 'string' ? path.resolve(filePath) : '';
      if (!p || !isOwnRecording(p)) return { ok: false, error: '只能删录音台录下的录音' };
      const { shell } = await import('electron');
      if (existsSync(p)) await shell.trashItem(p);
      const notes = p.replace(/\.[^.\\/]+$/, '.现场记录.md');
      if (existsSync(notes)) await shell.trashItem(notes).catch(() => { /* 记录删不掉不影响录音本身 */ });
      return { ok: true };
    } catch (e: any) {
      return { ok: false, error: e?.message ?? String(e) };
    }
  });

  ipcMain.handle('recording:close', async (_e, id: string, notes?: RecordingNotes) => {
    const r = open.get(id);
    if (!r) return { ok: false, error: 'recording-not-open' };
    open.delete(id);
    try {
      const bytes = fstatSync(r.fd).size - 44;
      writeSync(r.fd, wavHeader(Math.max(0, bytes)), 0, 44, 0);
      closeSync(r.fd);
      const seconds = Math.max(0, bytes) / (RATE * 2);
      let notesPath: string | undefined;
      if (notes && ((notes.captions?.length ?? 0) > 0 || (notes.marks?.length ?? 0) > 0)) {
        notesPath = r.path.replace(/\.wav$/i, '.现场记录.md');
        writeFileSync(notesPath, formatRecordingNotes(path.basename(r.path, '.wav'), seconds, notes), 'utf8');
      }
      return { ok: true, path: r.path, bytes, seconds, notesPath };
    } catch (e: any) {
      try { closeSync(r.fd); } catch { /* 已关 */ }
      return { ok: false, error: e?.message ?? String(e), path: r.path };
    }
  });
}
