import React, { useEffect, useMemo, useRef, useState } from 'react';
import { absoluteToAssetUrl } from '../../../../shared/assetUrlPath';
import { dispatchHint, dispatchOpFailed } from '../../../components/notifyEvents';
import { CustomSelect } from '../../../components/CustomSelect';
import './transcript-view.css';

export interface TranscriptSeg { speaker: string; at: number; text: string }
export interface ParsedTranscript { title: string; duration: string; segments: TranscriptSeg[] }

const AUDIO_EXTS = ['wav', 'm4a', 'mp3', 'aac', 'amr', 'ogg', 'flac', 'webm', 'mp4', 'mov'];

export function isTranscriptPath(p: string | undefined): boolean {
  return !!p && /\.转写\.md$/i.test(p);
}

const toSec = (t: string): number => t.split(':').reduce((acc, n) => acc * 60 + Number(n), 0);

/** 「**说话人1** `00:06`」后面跟一段正文; 读不出段落返回 null (交回普通 Markdown) */
export function parseTranscript(md: string): ParsedTranscript | null {
  const title = /^#\s+(.+)$/m.exec(md)?.[1]?.replace(/\s*·\s*转写稿\s*$/, '').trim() ?? '';
  const duration = /^时长\s+([\d:]+)/m.exec(md)?.[1] ?? '';
  const segments: TranscriptSeg[] = [];
  const re = /^\*\*(.+?)\*\*\s+`([\d:]+)`\s*\n([\s\S]*?)(?=^\*\*.+?\*\*\s+`[\d:]+`|(?![\s\S]))/gm;
  for (let m = re.exec(md); m; m = re.exec(md)) {
    const text = m[3]!.trim();
    if (text) segments.push({ speaker: m[1]!.trim(), at: toSec(m[2]!), text });
  }
  return segments.length ? { title, duration, segments } : null;
}

/** 说话人改名: 只改段首的「**旧名**」, 正文里出现的同样字不动 */
export function renameSpeaker(md: string, from: string, to: string): string {
  const esc = from.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return md.replace(new RegExp(`^\\*\\*${esc}\\*\\*(?=\\s+\`[\\d:]+\`)`, 'gm'), `**${to.replace(/\*/g, '')}**`);
}

export function isSegmentedSpeakers(speakers: readonly string[]): boolean {
  return speakers.some((s) => /^第\d+段·/.test(s));
}

/** 把同一个人合并成一个名字: 几个旧名逐个改成目标名 (改成已有的名字 = 合并) */
export function mergeSpeakers(md: string, from: readonly string[], to: string): string {
  return from.filter((f) => f && f !== to).reduce((acc, f) => renameSpeaker(acc, f, to), md);
}

/** 「.现场记录.md」里用户标的重点: 「- `00:12:30` 备注」 (节标题「## 标记的重点」; 老文件前面多两个字, 一并认) */
export function parseMarks(md: string): Array<{ at: number; note: string }> {
  const sec = /##\s*\S{0,4}标记的重点\s*\n([\s\S]*?)(?=\n##\s|$)/.exec(md)?.[1] ?? '';
  return [...sec.matchAll(/^-\s*`([\d:]+)`\s*(.*)$/gm)].map((m) => ({ at: toSec(m[1]!), note: (m[2] ?? '').replace(/^\(标记\)$/, '').trim() }));
}

const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  const h = Math.floor(t / 3600);
  const mm = String(Math.floor((t % 3600) / 60)).padStart(2, '0');
  const ss = String(t % 60).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};

/* 说话人配色: 按出现顺序轮换, 同一个人全文同色 */
const TONES = ['is-a', 'is-b', 'is-c', 'is-d'];

type Api = {
  surfaceReadFile?: (p: string, o?: unknown) => Promise<{ success: boolean; content?: string }>;
  surfaceWriteFile?: (p: string, c: string, o?: unknown) => Promise<{ success: boolean; error?: string }>;
};
const api = (): Api => ((window as { neox?: Api }).neox ?? {});

const send = (text: string) => { try { window.dispatchEvent(new CustomEvent('neox:composer-fill', { detail: { text, send: true } })); } catch { /* 输入框不在 */ } };

function highlight(text: string, q: string): React.ReactNode {
  if (!q) return text;
  const parts = text.split(q);
  return parts.flatMap((p, i) => (i === 0 ? [p] : [<mark key={i} className="nx-trs__hit">{q}</mark>, p]));
}

export const TranscriptView: React.FC<{ data: ParsedTranscript; path: string; content: string; isZh: boolean }> = ({ data, path, content, isZh }) => {
  const base = path.replace(/\.转写\.md$/i, '');
  const [extIdx, setExtIdx] = useState(0);
  const [now, setNow] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [marks, setMarks] = useState<Array<{ at: number; note: string }>>([]);
  /* 勾选要引用的段落 → 「把选中的 N 段整理进纪要」 */
  const [picked, setPicked] = useState<Set<number>>(() => new Set());
  const togglePick = (i: number) => setPicked((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  const [dur, setDur] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const noAudio = extIdx >= AUDIO_EXTS.length;
  const audioPath = noAudio ? '' : `${base}.${AUDIO_EXTS[extIdx]}`;
  const src = audioPath ? absoluteToAssetUrl(audioPath) : '';

  /* 现场录音的重点标记 */
  useEffect(() => {
    let alive = true;
    void api().surfaceReadFile?.(`${base}.现场记录.md`).then((r) => { if (alive && r?.success && r.content) setMarks(parseMarks(r.content)); }).catch(() => { /* 没有就没有 */ });
    return () => { alive = false; };
  }, [base]);

  const tone = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of data.segments) if (!m.has(s.speaker)) m.set(s.speaker, TONES[m.size % TONES.length]!);
    return m;
  }, [data.segments]);

  /* 每个标记落在哪一段 (起点 ≤ 标记时刻的最后一段) */
  const markedSeg = useMemo(() => {
    const m = new Map<number, string[]>();
    for (const k of marks) {
      let idx = 0;
      for (let i = 0; i < data.segments.length; i++) if (data.segments[i]!.at <= k.at) idx = i;
      m.set(idx, [...(m.get(idx) ?? []), k.note]);
    }
    return m;
  }, [marks, data.segments]);

  /* 正在播的那段 = 起点 ≤ 当前时间的最后一段 */
  const active = useMemo(() => {
    if (!playing && now === 0) return -1;
    let i = -1;
    for (let k = 0; k < data.segments.length; k++) if (data.segments[k]!.at <= now + 0.2) i = k;
    return i;
  }, [now, playing, data.segments]);

  const listRef = useRef<HTMLOListElement | null>(null);
  useEffect(() => {
    if (!playing || active < 0) return;
    const el = listRef.current?.children[active] as HTMLElement | undefined;
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [active, playing]);

  const q = query.trim();
  const hits = useMemo(() => (q ? data.segments.filter((s) => s.text.includes(q) || s.speaker.includes(q)).length : 0), [q, data.segments]);

  const seek = (at: number) => {
    const a = audioRef.current;
    if (!a || noAudio) return;
    a.currentTime = at;
    void a.play().catch(() => { /* 用户手势里调用, 一般不会失败 */ });
  };

  const commitRename = async () => {
    const from = editing;
    const to = draft.trim();
    setEditing(null);
    if (!from || !to || to === from) return;
    const r = await api().surfaceWriteFile?.(path, renameSpeaker(content, from, to));
    if (!r?.success) dispatchOpFailed({ op: isZh ? '改说话人名字' : 'Rename speaker', message: r?.error || (isZh ? '没写进文件' : 'Could not save') });
    else if (tone.has(to)) dispatchHint(isZh ? `已把「${from}」合并到「${to}」` : `Merged “${from}” into “${to}”`, 'success');
  };

  const speakers = [...tone.keys()];
  const segmented = isSegmentedSpeakers(speakers);
  const [mergeOpen, setMergeOpen] = useState(false);
  const [mergeFrom, setMergeFrom] = useState('');
  const [mergeTo, setMergeTo] = useState('');
  const doMerge = async () => {
    if (!mergeFrom || !mergeTo || mergeFrom === mergeTo) return;
    const r = await api().surfaceWriteFile?.(path, mergeSpeakers(content, [mergeFrom], mergeTo));
    if (!r?.success) { dispatchOpFailed({ op: isZh ? '合并说话人' : 'Merge speakers', message: r?.error || (isZh ? '没写进文件' : 'Could not save') }); return; }
    dispatchHint(isZh ? `已把「${mergeFrom}」合并到「${mergeTo}」` : `Merged “${mergeFrom}” into “${mergeTo}”`, 'success');
    setMergeFrom('');
  };

  const who = [...tone.keys()].join('、');
  const total = Math.max(dur, toSec(data.duration || '0'), (data.segments[data.segments.length - 1]?.at ?? 0) + 5);
  const sendPicked = () => {
    const rows = [...picked].sort((a, b) => a - b).map((i) => data.segments[i]!).map((s) => `[${clock(s.at)}] ${s.speaker}：${s.text}`);
    send(isZh
      ? `把下面这 ${rows.length} 段原话整理进会议纪要（来源：${path}），保持原意，每段注明时间；结合整份转写稿补全上下文：\n${rows.join('\n')}`
      : `Put these ${rows.length} excerpts into the meeting minutes (source: ${path}), faithful, with timestamps:\n${rows.join('\n')}`);
    setPicked(new Set());
  };
  const exportWord = () => send(isZh
    ? `把这份转写稿导出成 Word（谈话记录）：${path}。抬头写时间、地点【待补】、参加人（${who}），正文按发言逐段照录，不改原话，每段标时间；现场标记的重点加粗。放在同一文件夹。`
    : `Export this transcript as a Word record: ${path}. Verbatim by speaker with timestamps; marked points in bold.`);
  const ACTIONS: Array<{ key: string; label: string; text: string }> = isZh ? [
    { key: 'minutes', label: '整理会议纪要', text: `把这份转写稿整理成会议纪要：${path}${audioPath ? `（原录音 ${audioPath}）` : ''}。说话人：${who}。按议题归纳讨论内容和结论，不改原意，听不清的标【听不清】，出 Word 放在同一文件夹。` },
    { key: 'points', label: '提取要点', text: `从这份转写稿提取要点：${path}。参与人、时间线（每条注明出处时间）、各方观点、已达成的结论、分歧与待确认事项；出 Word。` },
    { key: 'todos', label: '待办清单', text: `根据这份转写稿列待办清单：${path}。每一项写清事项、负责人、截止时间（没提到的标【待定】）、出处时间；出 Word 表格。` },
  ] : [
    { key: 'minutes', label: 'Meeting minutes', text: `Turn this transcript into meeting minutes: ${path}. Speakers: ${who}. Group by topic with conclusions, faithful, mark inaudible parts; Word in the same folder.` },
    { key: 'points', label: 'Key points', text: `Extract key points from this transcript: ${path} — participants, timeline with timestamps, positions, conclusions, open questions; Word.` },
    { key: 'todos', label: 'Action items', text: `From this transcript list the action items (owner, due date, source timestamp): ${path}; Word table.` },
  ];

  return (
    <div className="nx-trs">
      <header className="nx-trs__head">
        <div className="nx-trs__headline">
          <div className="nx-trs__title">{data.title || (isZh ? '转写稿' : 'Transcript')}</div>
          <div className="nx-trs__meta">
            {[data.duration && (isZh ? `时长 ${data.duration}` : `Length ${data.duration}`),
              tone.size > 0 && (isZh ? `${tone.size} 位说话人` : `${tone.size} speakers`),
              isZh ? `${data.segments.length} 段` : `${data.segments.length} turns`,
              marks.length > 0 && (isZh ? `现场标记 ${marks.length} 处` : `${marks.length} marks`)].filter(Boolean).join(' · ')}
          </div>
        </div>
        <div className="nx-trs__actions">
          {ACTIONS.map((a) => <button key={a.key} type="button" className="nx-trs__act" onClick={() => send(a.text)}>{a.label}</button>)}
          <button type="button" className="nx-trs__act is-quiet" onClick={exportWord}>{isZh ? '导出 Word' : 'Export Word'}</button>
        </div>
      </header>
      {segmented && (
        <div className="nx-trs__seghint" role="note">
          <div className="nx-trs__seghint-row">
            <span>{isZh
              ? '长录音是分段识别的，各段的「说话人1」不一定是同一个人。听一下原录音，把同一个人合并成一个名字。'
              : 'This long recording was transcribed in parts; "Speaker 1" in different parts may be different people. Merge the ones that are the same person.'}</span>
            <button type="button" className="nx-trs__act" onClick={() => setMergeOpen((v) => !v)}>{isZh ? '合并说话人' : 'Merge speakers'}</button>
          </div>
          {mergeOpen && (
            <div className="nx-trs__merge">
              <CustomSelect className="nx-trs__merge-select" aria-label={isZh ? '要合并的说话人' : 'Speaker to merge'} placeholder={isZh ? '选一个说话人' : 'Pick a speaker'}
                value={mergeFrom} onChange={setMergeFrom} options={speakers.map((s) => ({ value: s, label: s }))} />
              <span className="nx-trs__merge-arrow">{isZh ? '并入' : 'into'}</span>
              <CustomSelect className="nx-trs__merge-select" aria-label={isZh ? '合并到' : 'Merge into'} placeholder={isZh ? '同一个人' : 'Same person'}
                value={mergeTo} onChange={setMergeTo} options={speakers.filter((s) => s !== mergeFrom).map((s) => ({ value: s, label: s }))} />
              <button type="button" className="nx-trs__act is-primary" disabled={!mergeFrom || !mergeTo || mergeFrom === mergeTo} onClick={() => void doMerge()}>{isZh ? '合并' : 'Merge'}</button>
            </div>
          )}
        </div>
      )}
      {noAudio ? (
        <div className="nx-trs__noaudio">{isZh ? '同一文件夹里没找到原录音, 只能看文字' : 'Original recording not found next to this file'}</div>
      ) : (
        <audio
          key={src}
          ref={audioRef}
          className="nx-trs__audio"
          src={src}
          controls
          preload="metadata"
          onError={() => setExtIdx((i) => i + 1)}
          onTimeUpdate={(e) => setNow(e.currentTarget.currentTime)}
          onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) setDur(e.currentTarget.duration); }}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
        />
      )}
      {/* 时间轴缩略: 谁在什么时候说 (按人配色) + ★ 重点 + 播放位置; 点哪跳哪 */}
      <div
        className="nx-trs__map"
        role="presentation"
        onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); seek(((e.clientX - r.left) / r.width) * total); }}
        title={isZh ? '点一下跳到这个位置' : 'Click to jump'}
      >
        {data.segments.map((s, i) => {
          const end = data.segments[i + 1]?.at ?? total;
          return <i key={i} className={`nx-trs__span ${tone.get(s.speaker)}`} style={{ left: `${(s.at / total) * 100}%`, width: `${Math.max(0.4, ((end - s.at) / total) * 100)}%` }} />;
        })}
        {marks.map((m, i) => <b key={i} className="nx-trs__pin" style={{ left: `${(m.at / total) * 100}%` }} />)}
        {(playing || now > 0) && <em className="nx-trs__head-pos" style={{ left: `${Math.min(100, (now / total) * 100)}%` }} />}
      </div>
      <div className="nx-trs__tools">
        <input
          className="nx-trs__search"
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={isZh ? '在转写稿里搜索（人名、金额、日期…）' : 'Search the transcript'}
        />
        {q && <span className="nx-trs__count">{isZh ? `${hits} 段命中` : `${hits} turns`}</span>}
        {picked.size > 0 ? (
          <span className="nx-trs__picked">
            <button type="button" className="nx-trs__act is-primary" onClick={sendPicked}>{isZh ? `把选中的 ${picked.size} 段整理进纪要` : `Use ${picked.size} excerpts`}</button>
            <button type="button" className="nx-trs__clear" onClick={() => setPicked(new Set())}>{isZh ? '取消' : 'Clear'}</button>
          </span>
        ) : (
          <span className="nx-trs__tip">{isZh ? '点名字改名 · 点时间播放 · 勾选段落引用到纪要' : 'Click a name to rename, a time to play, tick to quote'}</span>
        )}
      </div>
      {/* 改名时可直接选已有的名字 —— 选了就是把两个编号合并成同一个人 */}
      <datalist id="nx-trs-speakers">{speakers.map((s) => <option key={s} value={s} />)}</datalist>
      <ol className="nx-trs__list" ref={listRef}>
        {data.segments.map((s, i) => {
          const dim = q && !(s.text.includes(q) || s.speaker.includes(q));
          const notes = markedSeg.get(i);
          return (
            <li key={i} className={`nx-trs__seg${i === active ? ' is-active' : ''}${dim ? ' is-dim' : ''}${notes ? ' is-marked' : ''}`}>
              <div className="nx-trs__who">
                {editing === s.speaker ? (
                  <input
                    className="nx-trs__rename"
                    autoFocus
                    list="nx-trs-speakers"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onBlur={() => void commitRename()}
                    onKeyDown={(e) => { if (e.key === 'Enter') void commitRename(); if (e.key === 'Escape') setEditing(null); }}
                  />
                ) : (
                  <button type="button" className={`nx-trs__name ${tone.get(s.speaker)}`} onClick={() => { setEditing(s.speaker); setDraft(s.speaker); }} title={isZh ? '改名（全文生效）' : 'Rename (all turns)'}>
                    {s.speaker}
                  </button>
                )}
                <button type="button" className="nx-trs__at" onClick={() => seek(s.at)} disabled={noAudio} title={noAudio ? undefined : (isZh ? '从这里播放' : 'Play from here')}>
                  {notes && <span className="nx-trs__star" title={notes.filter(Boolean).join('\n') || (isZh ? '现场标记的重点' : 'Marked live')}>★</span>}
                  {clock(s.at)}
                </button>
              </div>
              <p className="nx-trs__text">{highlight(s.text, q)}</p>
              <label className={`nx-trs__pick${picked.has(i) ? ' is-on' : ''}`} title={isZh ? '引用到纪要' : 'Quote in minutes'}>
                <input type="checkbox" checked={picked.has(i)} onChange={() => togglePick(i)} />
              </label>
            </li>
          );
        })}
      </ol>
    </div>
  );
};

/** 预览入口用: 是转写稿且能读出段落就画转写稿, 否则返回 null 让调用方照常画 Markdown */
export function renderTranscriptIfAny(content: string, path: string | undefined, isZh: boolean): React.ReactElement | null {
  if (!isTranscriptPath(path)) return null;
  const data = parseTranscript(content);
  return data ? <TranscriptView data={data} path={path!} content={content} isZh={isZh} /> : null;
}
