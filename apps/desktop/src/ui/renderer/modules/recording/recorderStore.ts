/**
 * 会议录音引擎 (11-17; 11-25 改成通用会议录音) —— 不挂在任何组件上: 录音台 (右侧 Surface「会议录音」) 关掉、
 * 切到别的标签、用户在左边继续跟 Agent 聊, 录音照常进行; 顶栏状态胶囊也读这里。
 *
 *   麦克风 16kHz PCM ─┬→ 主进程 recording:append 边录边写 WAV (录到哪写到哪)
 *                     └→ 订阅网关流式识别 → 现场字幕 (按句, 带录音时刻 + 当时的说话人)
 *   用户操作: 切说话人 (我 / 对方 / 其他, 数字键) · 标记重点 (M) · 暂停 / 继续 · 结束 / 放弃
 *   结束: 写 WAV + 「.现场记录.md」(标记、说话人时间轴、现场字幕), 交给 Agent 区分说话人转写 → 整理会议纪要
 *
 * 失败如实说: 没麦克风权限、3 秒全是 0 (系统没给 Neox 麦克风权限时就是这样)、实时字幕起不来、写盘失败。
 */
import { startVoiceStream, type VoiceStream } from '../../utils/voiceStream';

export type RecPhase = 'idle' | 'checking' | 'ready' | 'starting' | 'recording' | 'paused' | 'saving';
export const ROLES = ['我', '对方', '其他'] as const;
export type Role = (typeof ROLES)[number];
export interface Caption { at: number; text: string; role: Role }
export interface Mark { at: number; note: string }
export interface RoleSpan { at: number; role: Role }

export interface RecState {
  phase: RecPhase;
  sessionId: string | null;
  /** 录音存到哪个文件夹 (当前项目); null = 主进程按会话任务文件夹 / 默认录音目录 */
  dir: string | null;
  secs: number;
  captions: Caption[];
  partial: string;
  marks: Mark[];
  role: Role;
  roleSpans: RoleSpan[];
  level: number[];
  /** 实时字幕不可用的原因 (录音照常) */
  asrDown: string | null;
  /** 麦克风一直没有声音 (3 秒全零) */
  micSilent: boolean;
  devices: Array<{ id: string; label: string }>;
  deviceId: string;
  /** 出错时的一句话 (开不了麦 / 建不了文件) */
  error: string | null;
  /** 系统层麦克风权限被拒 (界面给「打开系统设置」) */
  permDenied: boolean;
  path: string | null;
  /** 实时字幕开着 (耗转写额度); 默认关 = 只录音 */
  liveCaptions: boolean;
  recent: Array<SavedRecording & { organized: boolean }>;
  captionSecs: number;
}

export interface SavedRecording { dir?: string; sessionId?: string | null; path: string; seconds: number; notesPath?: string; marks: number; markAts?: number[]; spans: RoleSpan[]; at: number }
const LIVE_KEY = 'neox.recorder.liveCaptions';

/** 虚拟声卡 (BlackHole / 向日葵 / Zoom …): 录不到现场的人声 */
export const VIRTUAL_MIC = /virtual|blackhole|loopback|soundflower|zoomaudio|teams audio|aggregate|oray|聚集/i;
export function isVirtualMic(label: string | undefined): boolean { return !!label && VIRTUAL_MIC.test(label); }
/** 当前在用的设备名 (没选过 = 系统默认) */
export function currentDeviceLabel(s: RecState): string {
  return s.devices.find((d) => d.id === s.deviceId)?.label ?? '';
}

type Api = {
  recordingOpen?: (w: { sessionId?: string; dir?: string }) => Promise<{ ok: boolean; id?: string; path?: string; error?: string }>;
  recordingAppend?: (id: string, chunk: ArrayBuffer) => void;
  recordingClose?: (id: string, notes: unknown) => Promise<{ ok: boolean; path?: string; seconds?: number; notesPath?: string; error?: string }>;
  sttStreamStart?: (model?: string) => Promise<{ ok: boolean; streamId?: string; error?: string }>;
  sttStreamAudio?: (id: string, chunk: ArrayBuffer) => void;
  sttStreamStop?: (id: string) => Promise<unknown>;
  onSttStreamEvent?: (cb: (d: { streamId: string; type: string; text?: string; message?: string }) => void) => () => void;
  recordingMicAccess?: () => Promise<{ status: string; platform?: string }>;
  recordingExists?: (paths: string[]) => Promise<{ ok: boolean; exists?: boolean[] }>;
  recordingTrash?: (path: string) => Promise<{ ok: boolean; error?: string }>;
  recordingOpenMicSettings?: () => Promise<{ ok: boolean }>;
};

export function openMicSettings(): void { void api().recordingOpenMicSettings?.(); }
const api = (): Api => ((typeof window !== 'undefined' ? (window as { neox?: Api }).neox : undefined) ?? {});

const BYTES_PER_SEC = 16000 * 2;
const DEVICE_KEY = 'neox.recorder.deviceId';

export function takeNewSentences(full: string, consumed: number, final = false, last = ''): { sentences: string[]; consumed: number; partial: string; last: string } {
  const start = reanchor(full, consumed, last);
  const rest = full.slice(start);
  const sentences: string[] = [];
  let used = 0;
  let lastOut = last;
  const re = /[^。？！；?!;]*[。？！；?!;]+/g;
  for (let m = re.exec(rest); m; m = re.exec(rest)) {
    if (!final && !rest.slice(re.lastIndex).trim()) break;
    const s = m[0].trim();
    /* 光一个标点 (识别改写留下的「？」) 不算一句 */
    if (/[\p{L}\p{N}]/u.test(s)) { sentences.push(s); lastOut = s; }
    used = re.lastIndex;
  }
  return { sentences, consumed: start + used, partial: rest.slice(used).trim(), last: lastOut };
}

/** 定稿后识别还会把前文规整一遍 (「二0万」→「20万」、「2024年」→「2024 年」), 按字数记的位置就错开了 ——
 * 用上一句定稿的原文在附近重新找位置 (不计空白); 找不到才沿用原位置 */
function reanchor(full: string, consumed: number, last: string): number {
  if (!last) return Math.min(consumed, full.length);
  if (full.slice(Math.max(0, consumed - last.length), consumed) === last) return consumed;
  const from = Math.max(0, consumed - last.length - 60);
  const exact = full.indexOf(last, from);
  if (exact >= 0) return exact + last.length;
  /* 不计空白, 从整句往短了试 (句尾几个字通常不会被改写, 如「二0万元。」→「20 万元。」靠「万元。」对上) */
  const chars = [...last.replace(/\s+/g, '')];
  for (let k = chars.length; k >= Math.min(3, chars.length); k--) {
    const pat = chars.slice(chars.length - k).map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*');
    const m = new RegExp(pat, 'g');
    m.lastIndex = from;
    const hit = m.exec(full);
    if (hit && hit.index <= consumed + 60) return hit.index + hit[0].length;
  }
  return Math.min(consumed, full.length);
}

const HISTORY_KEY = 'neox.recorder.history';
const HISTORY_MAX = 30;
type HistoryItem = SavedRecording & { organized: boolean };

/** 纯函数: localStorage 原文 → 记录 (坏的 / 缺路径的丢掉) */
export function parseRecordingHistory(raw: string | null): HistoryItem[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter((r): r is HistoryItem => !!r && typeof r === 'object' && typeof (r as HistoryItem).path === 'string' && !!(r as HistoryItem).path)
      .map((r) => {
        /* 老版本记录的文件夹字段叫 caseDir */
        const { caseDir, ...rest } = r as HistoryItem & { caseDir?: unknown };
        const dir = typeof rest.dir === 'string' && rest.dir ? rest.dir : typeof caseDir === 'string' && caseDir ? caseDir : undefined;
        return { ...rest, ...(dir ? { dir } : {}), spans: Array.isArray(r.spans) ? r.spans : [], seconds: Number(r.seconds) || 0, marks: Number(r.marks) || 0, organized: !!r.organized };
      })
      .slice(0, HISTORY_MAX);
  } catch { return []; }
}
function loadHistory(): HistoryItem[] {
  try { return parseRecordingHistory(localStorage.getItem(HISTORY_KEY)); } catch { return []; }
}
function saveHistory(list: HistoryItem[]): void {
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX))); } catch { /* 存不下就只留内存 */ }
}

let state: RecState = {
  phase: 'idle', sessionId: null, dir: null, secs: 0, captions: [], partial: '', marks: [], role: '我', roleSpans: [],
  level: Array(32).fill(0), asrDown: null, micSilent: false, devices: [], deviceId: '', error: null, permDenied: false, path: null,
  liveCaptions: (() => { try { return localStorage.getItem(LIVE_KEY) === '1'; } catch { return false; } })(),
  recent: loadHistory(),
  captionSecs: 0,
};
const listeners = new Set<() => void>();
function set(patch: Partial<RecState>): void {
  const prevRecent = state.recent;
  state = { ...state, ...patch };
  if (state.recent !== prevRecent) saveHistory(state.recent);
  for (const l of listeners) l();
}

/** 打开录音台时: 文件已经不在的 (在访达里挪走 / 删了) 从记录里拿掉 —— 列表跟磁盘一致 */
export async function pruneMissingRecordings(): Promise<void> {
  const list = state.recent;
  if (!list.length) return;
  const r = await api().recordingExists?.(list.map((x) => x.path)).catch(() => null);
  if (!r?.ok || !Array.isArray(r.exists) || r.exists.length !== list.length) return;
  if (r.exists.every(Boolean)) return;
  set({ recent: state.recent.filter((x) => r.exists![list.findIndex((y) => y.path === x.path)] !== false) });
}

/** 删一段录音: 音频 + 现场记录移到废纸篓 / 回收站, 成功了才从记录里拿掉 (失败就是失败, 不先改列表) */
export async function deleteRecording(path: string): Promise<{ ok: boolean; error?: string }> {
  const r = await api().recordingTrash?.(path).catch((e: unknown) => ({ ok: false, error: String((e as Error)?.message ?? e) }));
  if (!r) return { ok: false, error: '这个版本不支持删除录音' };
  if (!r.ok) return r;
  set({ recent: state.recent.filter((x) => x.path !== path) });
  return { ok: true };
}
export function subscribeRecorder(fn: () => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function getRecorder(): RecState { return state; }

let recId: string | null = null;
let sttId: string | null = null;
let voice: VoiceStream | null = null;
let probe: VoiceStream | null = null;
let bytes = 0;
let consumed = 0;
let paused = false;
let peak = 0;
let unsub: (() => void) | null = null;
let ticker: number | null = null;
let dirRef: string | undefined;
let probeAt = 0;
let lastSent = '';
let sentAt: { at: number; role: Role } | null = null;

const secondsNow = () => bytes / BYTES_PER_SEC;

let lastTick = 0;
function startTicker(): void {
  if (ticker != null) return;
  lastTick = Date.now();
  ticker = window.setInterval(() => {
    const nowMs = Date.now();
    /* 实时字幕开着、在录 (不算暂停) 的时长 —— 转写额度按这个扣 */
    const captionSecs = sttId && state.phase === 'recording' ? state.captionSecs + (nowMs - lastTick) / 1000 : state.captionSecs;
    lastTick = nowMs;
    const an = (voice ?? probe)?.analyser;
    let v = 0;
    if (an && !paused) {
      const buf = new Float32Array(an.fftSize);
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!;
      const db = 20 * Math.log10(Math.sqrt(sum / buf.length) || 1e-8);
      v = Math.max(0, Math.min(1, (db + 60) / 50));
    }
    /* 试音阶段也判: 开录前就让用户知道这个麦录不到声音, 不要录了 10 分钟才发现 */
    const micSilent = peak === 0 && (state.phase === 'recording' ? secondsNow() > 3 : state.phase === 'ready' && probeAt > 0 && Date.now() - probeAt > 3000);
    set({ secs: secondsNow(), level: [...state.level.slice(1), v], micSilent, captionSecs });
  }, 70);
}
function stopTicker(): void { if (ticker != null) { window.clearInterval(ticker); ticker = null; } }

/** 列麦克风; 设备名要在拿过一次权限后才有 */
export async function refreshDevices(): Promise<void> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    const devices = all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
      .map((d) => ({ id: d.deviceId, label: d.label || '麦克风' }));
    const saved = localStorage.getItem(DEVICE_KEY) ?? '';
    const keep = devices.some((d) => d.id === saved) ? saved : (state.deviceId && devices.some((d) => d.id === state.deviceId) ? state.deviceId : '');
    // 没选过: 下拉框显示的就是实际在录的那个 —— 挑第一个真麦克风, 不落到 BlackHole 这类虚拟声卡 (录出来全是静音)
    set({ devices, deviceId: keep || (devices.find((d) => !VIRTUAL_MIC.test(d.label)) ?? devices[0])?.id || '' });
  } catch { /* 没有设备 API */ }
}

/** 系统里开麦克风权限的位置 (按平台说) */
export function micSettingsPath(): string {
  return typeof navigator !== 'undefined' && /Win/i.test(navigator.platform)
    ? '「设置 › 隐私和安全性 › 麦克风」' : '「系统设置 › 隐私与安全性 › 麦克风」';
}
const PERM_DENIED = () => `没有麦克风权限。到${micSettingsPath()}里允许 Mevrel。`;

export async function micError(e: unknown): Promise<{ error: string; permDenied: boolean }> {
  const name = (e as { name?: string })?.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    const access = await api().recordingMicAccess?.().catch(() => null);
    if (access?.status === 'denied' || access?.status === 'restricted') return { error: PERM_DENIED(), permDenied: true };
    return { error: access?.status === 'granted'
      ? '麦克风权限已开启，但这次没能连接。请点「重新检测」；仍不行时，退出并重新打开 Mevrel。'
      : '暂时无法连接麦克风。请点「重新检测」，出现授权提示时选择允许。', permDenied: false };
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return { error: '没找到这个麦克风, 插好或换一个再试。', permDenied: false };
  return { error: '麦克风打不开, 可能被别的程序 (会议软件等) 占着, 关掉后点「重新检测」。', permDenied: false };
}

const onProbe = (chunk: ArrayBuffer) => { const a = new Int16Array(chunk); for (let i = 0; i < a.length; i += 64) peak = Math.max(peak, Math.abs(a[i]!)); };

/** 打开录音台: 先要系统权限, 再试麦 (电平条动起来, 用户能看到声音进来了), 不写盘 */
export async function prepareRecorder(sessionId: string | null, dir?: string): Promise<void> {
  if (state.phase !== 'idle' && state.phase !== 'ready') return;
  dirRef = dir;
  set({ phase: 'checking', sessionId, dir: dir ?? null, error: null, permDenied: false, micSilent: false, secs: 0, captions: [], partial: '', marks: [] });
  await stopProbe();
  peak = 0; probeAt = 0; bytes = 0;
  /* 系统层权限: 没决定过的会弹系统授权框; 明确拒过的直接说, 给「打开系统设置」 */
  const access = await api().recordingMicAccess?.().catch(() => null);
  if (access && (access.status === 'denied' || access.status === 'restricted')) {
    set({ phase: 'idle', permDenied: true, error: PERM_DENIED() });
    return;
  }
  try {
    probe = await startVoiceStream(onProbe, { silenceMs: 0, deviceId: state.deviceId || undefined });
    const used = state.deviceId;
    await refreshDevices();
    if (!used && state.deviceId) {
      // 头一次拿到设备名才挑出真麦克风, 换到它上面试麦, 跟下拉框一致
      await stopProbe();
      probe = await startVoiceStream(onProbe, { silenceMs: 0, deviceId: state.deviceId });
    }
    probeAt = Date.now();
    set({ phase: 'ready' });
    startTicker();
  } catch (e: any) {
    set({ phase: 'idle', ...await micError(e) });
  }
}

async function stopProbe(): Promise<void> {
  try { probe?.stop(); } catch { /* 已停 */ }
  probe = null;
}

export function setPreferredDevice(id: string): void {
  try { localStorage.setItem(DEVICE_KEY, id); } catch { /* 无痕 */ }
  if (state.phase === 'idle') set({ deviceId: id });
}

/** 设置页列麦克风: 只读设备表 (拿过一次麦克风权限后才有名字), 不开麦 */
export async function listMicrophones(): Promise<Array<{ id: string; label: string }>> {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
      .map((d) => ({ id: d.deviceId, label: d.label }));
  } catch { return []; }
}

export function preferredDeviceId(): string {
  try { return localStorage.getItem(DEVICE_KEY) ?? ''; } catch { return ''; }
}

export async function chooseDevice(id: string): Promise<void> {
  localStorage.setItem(DEVICE_KEY, id);
  set({ deviceId: id });
  if (state.phase === 'ready' || state.phase === 'idle') { set({ phase: 'idle' }); await prepareRecorder(state.sessionId, dirRef); }
}

export function setRole(role: Role): void {
  if (state.role === role) return;
  const spans = state.phase === 'recording' || state.phase === 'paused' ? [...state.roleSpans, { at: secondsNow(), role }] : state.roleSpans;
  set({ role, roleSpans: spans });
}

export async function startRecording(): Promise<void> {
  const a = api();
  if (state.phase !== 'ready') return;
  if (!a.recordingOpen || !a.recordingAppend) { set({ error: '这个版本不支持现场录音' }); return; }
  set({ phase: 'starting', captions: [], partial: '', marks: [], secs: 0, captionSecs: 0, asrDown: null, micSilent: false, error: null, roleSpans: [{ at: 0, role: state.role }] });
  bytes = 0; consumed = 0; lastSent = ''; sentAt = null; paused = false; peak = 0;
  await stopProbe();
  const opened = await a.recordingOpen({ sessionId: state.sessionId ?? undefined, dir: dirRef });
  if (!opened.ok || !opened.id) { set({ phase: 'ready', error: opened.error || '没能建录音文件' }); return; }
  recId = opened.id;
  set({ path: opened.path ?? null });
  if (state.liveCaptions) await startStt();
  try {
    voice = await startVoiceStream((chunk) => {
      if (paused || !recId) return;
      api().recordingAppend?.(recId, chunk);
      bytes += chunk.byteLength;
      const s = new Int16Array(chunk);
      for (let i = 0; i < s.length; i += 64) peak = Math.max(peak, Math.abs(s[i]!));
      if (sttId) api().sttStreamAudio?.(sttId, chunk);
    }, { silenceMs: 0, deviceId: state.deviceId || undefined });
  } catch (e: any) {
    await teardown();
    if (recId) await a.recordingClose?.(recId, {});
    recId = null;
    set({ phase: 'idle', ...await micError(e) });
    return;
  }
  set({ phase: 'recording' });
  startTicker();
}

/** 实时字幕开关 (默认关): 字幕要一直调识别, 耗转写额度; 只录音不耗。录到一半也能开 / 关, 下次沿用 */
export async function setLiveCaptions(on: boolean): Promise<void> {
  try { localStorage.setItem(LIVE_KEY, on ? '1' : '0'); } catch { /* 无痕 */ }
  set({ liveCaptions: on, asrDown: null });
  if (!recId) return;
  if (on && !sttId) await startStt();
  else if (!on && sttId) await stopStt();
}

async function stopStt(): Promise<void> {
  const id = sttId;
  sttId = null;
  unsub?.(); unsub = null;
  if (id) { try { await api().sttStreamStop?.(id); } catch { /* 已断 */ } }
  set({ partial: '' });
}

async function startStt(): Promise<void> {
  const a = api();
  consumed = 0; lastSent = ''; sentAt = null;
  const st = await a.sttStreamStart?.('fun-asr-realtime').catch((e: unknown) => ({ ok: false, error: String(e) }));
  if (st?.ok && 'streamId' in st && st.streamId) {
    sttId = st.streamId;
    unsub = a.onSttStreamEvent?.((d) => {
      if (d.streamId !== sttId) return;
      if ((d.type === 'transcript' || d.type === 'final') && typeof d.text === 'string') {
        const r = takeNewSentences(d.text, consumed, d.type === 'final', lastSent);
        consumed = r.consumed; lastSent = r.last;
        const now = secondsNow();
        /* 一句的时刻 = 这句开口的时刻 (头一次出现在识别里), 不是定稿那一刻; 角色也取开口时的 */
        const add = r.sentences.map((text, i) => ({ at: i === 0 && sentAt != null ? sentAt.at : Math.max(0, now - 1.5), text, role: i === 0 && sentAt != null ? sentAt.role : state.role }));
        if (add.length) sentAt = r.partial ? { at: Math.max(0, now - 1), role: state.role } : null;
        else if (r.partial && sentAt == null) sentAt = { at: Math.max(0, now - 1), role: state.role };
        set({ captions: add.length ? [...state.captions, ...add] : state.captions, partial: r.partial });
      } else if (d.type === 'error') set({ asrDown: d.message || '实时字幕断了' });
    }) ?? null;
  } else set({ asrDown: st?.error || '实时字幕不可用（需要登录订阅）' });
}

export function togglePause(): void {
  if (state.phase !== 'recording' && state.phase !== 'paused') return;
  paused = !paused;
  set({ phase: paused ? 'paused' : 'recording' });
}

export function addMark(note?: string): void {
  if (state.phase !== 'recording' && state.phase !== 'paused') return;
  const last = note ?? (state.partial || state.captions[state.captions.length - 1]?.text || '');
  set({ marks: [...state.marks, { at: secondsNow(), note: last.slice(0, 80) }] });
}

async function teardown(): Promise<void> {
  try { voice?.stop(); } catch { /* 已停 */ }
  voice = null;
  if (sttId) { try { await api().sttStreamStop?.(sttId); } catch { /* 已断 */ } }
  sttId = null;
  unsub?.(); unsub = null;
}

/** 交给 Agent 整理一段录好的录音 (刚结束时, 或之后在「刚录好的」里点「整理纪要」) */
export function minutesPrompt(r: SavedRecording): string {
  const clock = (s: number) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  const spans = r.spans;
  const roleLine = spans.length > 1 ? `现场说话人（我在录音台上切换的）：${spans.map((s) => `${clock(s.at)} 起 ${s.role}`).join('；')}。转写后按这个时间轴给说话人命名。` : '';
  return [
    `这是现场录的会议录音：${r.path}（时长 ${clock(r.seconds)}）。`,
    `本次整理的材料与输出目录：${r.dir || r.path.replace(/[\\/][^\\/]+$/, '')}。纪要写在这个文件夹里，不要混用其他项目的材料。`,
    r.notesPath ? `现场记录（${r.marks ? `我标的 ${r.marks} 处重点` : '现场字幕'}）在：${r.notesPath}` : '',
    roleLine,
    '请：1. 用 transcribe_recording 转写，区分说话人，并把转写稿里的说话人改成实际身份；2. 结合现场标记的重点，整理会议纪要（议题、结论、待办与负责人、下一步），出 Word 放在上面的文件夹。',
  ].filter(Boolean).join('\n');
}

/** 结束: 存好文件; mode=minutes 时返回交给 Agent 的那段话 (调用方发出去); save = 只存, 之后再整理; discard = 放弃 */
export async function finishRecording(modeOrDiscard: boolean | 'save' | 'minutes' | 'discard'): Promise<{ ok: boolean; text?: string; path?: string; error?: string }> {
  const mode = modeOrDiscard === true ? 'discard' : modeOrDiscard === false ? 'minutes' : modeOrDiscard;
  const discard = mode !== 'minutes';
  if (!recId) return { ok: false, error: 'not-recording' };
  set({ phase: 'saving' });
  await teardown();
  stopTicker();
  /* 最后那句还没等到「后面接新字」就结束了 —— 原样落进现场记录, 不丢 */
  const tail = state.partial ? [{ at: Math.max(0, secondsNow() - 1.5), text: state.partial, role: state.role }] : [];
  const notes = {
    captions: [...state.captions, ...tail].map((c) => ({ at: c.at, text: `【${c.role}】${c.text}` })),
    marks: state.marks,
  };
  const res = await api().recordingClose?.(recId, notes);
  recId = null;
  set({ phase: 'idle', path: null, level: Array(32).fill(0) });
  if (!res?.ok || !res.path) return { ok: false, error: res?.error || '没存上' };
  const saved: SavedRecording = { dir: state.dir ?? undefined, sessionId: state.sessionId, path: res.path, seconds: res.seconds ?? 0, notesPath: res.notesPath, marks: state.marks.length, markAts: state.marks.map((m) => m.at), spans: state.roleSpans, at: Date.now() };
  /* 只存的 (和整理过的) 都挂在「刚录好的」里, 随时能再点「整理纪要」 */
  if (mode !== 'discard') set({ recent: [{ ...saved, organized: mode === 'minutes' }, ...state.recent.filter((x) => x.path !== saved.path)].slice(0, HISTORY_MAX) });
  if (discard) return { ok: true, path: res.path };
  return { ok: true, text: minutesPrompt(saved), path: res.path };
}

export function markOrganized(path: string): void {
  set({ recent: state.recent.map((r) => (r.path === path ? { ...r, organized: true } : r)) });
}

export async function closeRecorder(): Promise<void> {
  if (state.phase === 'recording' || state.phase === 'paused' || state.phase === 'starting') return; /* 录着不关 */
  stopTicker();
  await stopProbe();
  set({ phase: 'idle', error: null });
}
