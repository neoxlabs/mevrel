import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  ROLES, addMark, chooseDevice, closeRecorder, currentDeviceLabel, deleteRecording, finishRecording, getRecorder, isVirtualMic, markOrganized,
  minutesPrompt, openMicSettings, prepareRecorder, pruneMissingRecordings, refreshDevices, setLiveCaptions, setRole, startRecording,
  subscribeRecorder, togglePause, type Role, type SavedRecording,
} from './recorderStore';
import { trashName } from '../../utils/fileManagerLabels';
import { CapabilityNotice, useCapability } from '../shell/CapabilityGate';
import { getWorkProjectFilter } from '../shell/workProjects';
import { useI18n } from '../../hooks/useI18n';
import { confirmAsync } from '../../components/confirmEvents';
import { dispatchHint, dispatchOpFailed } from '../../components/notifyEvents';
import { CustomSelect } from '../../components/CustomSelect';
import { RecordingPlayer } from './RecordingPlayer';
import './recorder-surface.css';

const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const ROLE_TONE: Record<Role, string> = { 我: 'is-me', 对方: 'is-other', 其他: 'is-misc' };
const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;
const sendToAgent = (recording: SavedRecording) => {
  window.dispatchEvent(new CustomEvent('neox:start-task-session', { detail: {
    name: '整理会议纪要', prompt: minutesPrompt(recording),
    projectDir: recording.dir || recording.path.replace(/[\\/][^\\/]+$/, ''),
  } }));
};

const MicIcon = () => (
  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><rect x="5.5" y="1.8" width="5" height="8" rx="2.5" /><path d="M3.2 7.6a4.8 4.8 0 0 0 9.6 0M8 12.4v1.8" /></svg>
);

export const RecorderSurfaceViewer: React.FC<{ sessionId?: string | null }> = ({ sessionId }) => {
  const { isZh } = useI18n();
  const st = useSyncExternalStore(subscribeRecorder, getRecorder, getRecorder);
  const transcribeCap = useCapability('legal.transcribe');
  const [tab, setTab] = useState<'captions' | 'marks'>('captions');
  const live = st.phase === 'recording' || st.phase === 'paused';
  const busy = st.phase === 'starting' || st.phase === 'saving';

  /* 打开录音台就试麦 (不写盘); 关掉 (卸载) 时没在录就把麦克风放掉 */
  useEffect(() => {
    if (getRecorder().phase === 'idle') void prepareRecorder(sessionId ?? null, getWorkProjectFilter() ?? undefined);
    return () => { void closeRecorder(); };
  }, [sessionId]);
  useEffect(() => { void pruneMissingRecordings(); }, []);
  const [showAll, setShowAll] = useState(false);
  const removeRecording = async (r: SavedRecording) => {
    const ok = await confirmAsync({
      title: isZh ? `删除「${baseName(r.path)}」？` : `Delete “${baseName(r.path)}”?`,
      message: isZh
        ? `录音和现场记录会移到${trashName(isZh)}，需要时可以从那里恢复。已经整理出的转写稿、纪要不受影响。`
        : `The audio and live notes move to the ${trashName(isZh)}; you can restore them from there. Transcripts and minutes are kept.`,
      variant: 'danger',
      confirmLabel: isZh ? '删除' : 'Delete',
    });
    if (!ok) return;
    const res = await deleteRecording(r.path);
    if (!res.ok) dispatchOpFailed({ op: isZh ? '删除录音' : 'Delete recording', message: res.error || '' });
    else dispatchHint(isZh ? `已移到${trashName(isZh)}` : `Moved to ${trashName(isZh)}`, 'success');
  };
  const roleRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const onRoleKey = (e: React.KeyboardEvent, i: number) => {
    const n = ROLES.length;
    const to = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? (i + 1) % n : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? (i + n - 1) % n : -1;
    if (to < 0) return;
    e.preventDefault();
    setRole(ROLES[to]!);
    roleRefs.current[to]?.focus();
  };

  /* 快捷键: M 标重点; 开了实时字幕时数字键切说话人 (输入框里不抢) */
  useEffect(() => {
    if (!live) return;
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const n = Number(e.key);
      if (getRecorder().liveCaptions && n >= 1 && n <= ROLES.length) { e.preventDefault(); setRole(ROLES[n - 1]!); }
      else if (e.key === 'm' || e.key === 'M') { e.preventDefault(); addMark(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [live]);

  const capsRef = React.useRef<HTMLOListElement | null>(null);
  useEffect(() => { capsRef.current?.scrollTo({ top: capsRef.current.scrollHeight, behavior: 'smooth' }); }, [st.captions.length, st.partial]);

  const retry = () => void prepareRecorder(sessionId ?? null, getWorkProjectFilter() ?? undefined);
  // 从系统设置回到录音台时自动重试；录制中不触碰麦克风。
  useEffect(() => {
    const recheck = () => {
      const s = getRecorder();
      if (document.visibilityState !== 'hidden' && s.phase === 'idle' && s.error) retry();
    };
    window.addEventListener('focus', recheck);
    document.addEventListener('visibilitychange', recheck);
    return () => {
      window.removeEventListener('focus', recheck);
      document.removeEventListener('visibilitychange', recheck);
    };
  }, [sessionId]);
  const finish = async (mode: 'save' | 'minutes' | 'discard') => {
    if (mode === 'discard' && !(await confirmAsync({ title: isZh ? '放弃这段录音?' : 'Discard this recording?', message: isZh ? '音频文件仍留在文件夹里, 只是不再列出、不整理。' : 'The audio stays on disk but will not be processed.', confirmLabel: isZh ? '放弃' : 'Discard', variant: 'danger' }))) return;
    const r = await finishRecording(mode);
    if (!r.ok) { dispatchOpFailed({ op: isZh ? '保存录音' : 'Save recording', message: r.error || '' }); return; }
    if (mode === 'save') dispatchHint(isZh ? '录音已保存, 需要时点「整理纪要」' : 'Saved. Organize it whenever you need.', 'success');
    else if (mode === 'discard') dispatchHint(isZh ? '已放弃, 音频仍在文件夹里' : 'Discarded', 'info');
    else if (r.path) {
      const recording = getRecorder().recent.find(x => x.path === r.path);
      if (recording) sendToAgent(recording);
    }
    retry();
  };
  const organize = (path: string) => {
    const rec = getRecorder().recent.find((x) => x.path === path);
    if (!rec) return;
    sendToAgent(rec);
    markOrganized(path);
  };

  const markAt = useMemo(() => new Set(st.marks.map((m) => Math.floor(m.at))), [st.marks]);
  const devLabel = currentDeviceLabel(st);
  const virtual = isVirtualMic(devLabel);
  const hearing = st.level.slice(-6).some((v) => v > 0.04);
  const folderName = (st.dir ?? '').split(/[\\/]/).filter(Boolean).pop();
  const stateText = st.phase === 'recording' ? (isZh ? '录音中' : 'Recording')
    : st.phase === 'paused' ? (isZh ? '已暂停' : 'Paused')
    : st.phase === 'saving' ? (isZh ? '正在保存…' : 'Saving…')
    : st.phase === 'starting' ? (isZh ? '准备中…' : 'Starting…')
    : st.phase === 'checking' ? (isZh ? '检测麦克风…' : 'Checking mic…')
    : (isZh ? '会议录音' : 'Recorder');
  const levelText = st.phase === 'checking' ? (isZh ? '检测中' : 'Checking')
    : st.error ? (isZh ? '不可用' : 'Unavailable')
    : st.phase === 'paused' ? (isZh ? '已暂停' : 'Paused')
    : st.micSilent ? (isZh ? '没有声音' : 'No sound')
    : hearing ? (isZh ? '有声音' : 'Hearing you') : (isZh ? '安静' : 'Quiet');
  const levelTone = st.error || st.micSilent ? 'is-bad' : hearing && st.phase !== 'paused' ? 'is-ok' : '';
  /* 下拉: 真麦克风在前; 虚拟声卡标出来 */
  const micOptions = [
    ...st.devices.filter((d) => !isVirtualMic(d.label)).map((d) => ({ value: d.id, label: d.label })),
    ...st.devices.filter((d) => isVirtualMic(d.label)).map((d) => ({ value: d.id, label: d.label, hint: isZh ? '虚拟声卡 · 录不到现场的声音' : 'Virtual device' })),
  ];
  if (!micOptions.length) micOptions.push({ value: '', label: isZh ? '系统默认麦克风' : 'System default' });

  /* 实时字幕走「录音转写」额度 (V-4): 没开通 / 用完时开关打不开, 下面一句人话 + 开通; 已经开着的不替用户关 */
  const captionGate = transcribeCap.status === 'locked' || transcribeCap.status === 'exhausted' ? transcribeCap.status : null;
  /* 11-19 紧凑版: 开关缩成一行「◯ 实时字幕 · 一句注」, 跟按钮放在同一排, 不再单独占一块 */
  const captionNote = live && st.liveCaptions && st.captionSecs > 0
    ? (isZh ? `本场约 ${Math.max(1, Math.ceil(st.captionSecs / 60))} 分钟` : `~${Math.max(1, Math.ceil(st.captionSecs / 60))} min used`)
    : (isZh ? '耗转写额度' : 'uses quota');
  const CaptionSwitch = (
    <label className={`nx-rs__switch${st.liveCaptions ? ' is-on' : ''}`} title={isZh ? '边录边出文字, 会消耗转写额度; 关着只录音' : 'Uses transcription quota; off = record only'}>
      <input type="checkbox" checked={st.liveCaptions} disabled={busy || (!!captionGate && !st.liveCaptions)} onChange={(e) => void setLiveCaptions(e.target.checked)} />
      <span className="nx-rs__switch-track" aria-hidden><i /></span>
      <span className="nx-rs__switch-text">{isZh ? '实时字幕' : 'Live captions'}<small>{captionNote}</small></span>
    </label>
  );
  const CaptionGate = captionGate ? <div className="nx-rs__gate"><CapabilityNotice status={captionGate} capability="legal.transcribe" compact /></div> : null;

  return (
    <div className="nx-rs">
      {/* ── 头: 状态 + 计时 (+ 存到哪个文件夹) ── */}
      <header className="nx-rs__head">
        <span className={`nx-rs__dot${st.phase === 'recording' ? ' is-live' : st.phase === 'paused' ? ' is-paused' : ''}`} aria-hidden />
        <span className="nx-rs__state">{stateText}</span>
        <span className="nx-rs__time">{clock(st.secs)}</span>
        {folderName && (
          <span className="nx-rs__folder" title={isZh ? `录音存入「${folderName}」\n${st.dir ?? ''}` : `Saving to ${folderName}\n${st.dir ?? ''}`}>
            <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round"><path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z" /></svg>
            <span>{folderName}</span>
          </span>
        )}
      </header>

      {/* ── 麦克风 + 电平: 用哪个麦、声音进没进来, 放在一块看 ── */}
      <div className={`nx-rs__meter${live ? ' is-live' : ''}`}>
        <CustomSelect
          className={`nx-rs__mic${virtual ? ' is-warn' : ''}`}
          aria-label={isZh ? '麦克风' : 'Microphone'}
          icon={<MicIcon />}
          value={st.deviceId}
          options={micOptions}
          disabled={live || busy}
          onOpen={() => void refreshDevices()}
          onChange={(v) => void chooseDevice(v)}
        />
        <div className="nx-rs__wave" aria-hidden>
          {st.level.map((v, i) => <i key={i} style={{ transform: `scaleY(${0.08 + v * 0.92})` }} />)}
        </div>
        <span className={`nx-rs__level ${levelTone}`} role="status">{levelText}</span>
      </div>

      {/* ── 异常: 一件事一行, 后面直接给能点的动作 ── */}
      {st.error && (
        <div className="nx-rs__alert is-bad">
          <span className="nx-rs__alert-text">{st.error}</span>
          <span className="nx-rs__alert-acts">
            {st.permDenied && <button type="button" className="is-solid" onClick={openMicSettings}>{isZh ? '打开系统设置' : 'Open settings'}</button>}
            <button type="button" onClick={retry}>{isZh ? '重新检测' : 'Retry'}</button>
          </span>
        </div>
      )}
      {!st.error && st.micSilent && (
        <div className="nx-rs__alert is-bad">
          <span className="nx-rs__alert-text">{virtual
            ? (isZh ? `「${devLabel}」是虚拟声卡, 录不到现场的声音, 在上面换成电脑自带或外接的麦克风。` : `"${devLabel}" is a virtual device. Pick a real microphone above.`)
            : (isZh ? `还没检测到声音。请对着麦克风说一句话；没有反应时，在上方换一个麦克风再试。` : 'No sound. Check the mic is not muted and Mevrel has permission.')}</span>

        </div>
      )}
      {live && st.liveCaptions && st.asrDown && (
        <div className="nx-rs__alert">
          <span className="nx-rs__alert-text">{isZh ? '实时字幕暂不可用，录音会继续保存。稍后可再整理纪要。' : 'Live captions unavailable; audio is still recorded.'}</span>
        </div>
      )}

      {/* ── 开录前 ── */}
      {!live && !busy && (
        <section className="nx-rs__ready">
          <div className="nx-rs__row">
            <button type="button" className="nx-rs__start" disabled={st.phase !== 'ready'} onClick={() => void startRecording()}>
              <span className="nx-rs__start-dot" aria-hidden />{isZh ? '开始录音' : 'Start recording'}
            </button>
            <span className="nx-rs__spacer" />
            {CaptionSwitch}
          </div>
          {CaptionGate}
          {st.recent.length > 0 && (
            <div className="nx-rs__recent">
              <div className="nx-rs__recent-title">{isZh ? '录音记录' : 'Recordings'}</div>
              {(showAll ? st.recent : st.recent.slice(0, 5)).map((r) => {
                const folderOf = (r.dir ?? '').split(/[\\/]/).filter(Boolean).pop();
                return (
                  <div key={r.path} className="nx-rs__recent-row">
                    <span className="nx-rs__recent-name" title={r.path}>{baseName(r.path)}</span>
                    <span className="nx-rs__recent-meta">{[clock(r.seconds), r.marks ? `★${r.marks}` : '', folderOf ?? ''].filter(Boolean).join(' · ')}</span>
                    <RecordingPlayer path={r.path} seconds={r.seconds} marks={r.markAts} zh={isZh} />
                    <button type="button" className="nx-rs__btn is-sm" onClick={() => void (window as { neox?: { fsRevealInFinder?: (p: string) => Promise<unknown> } }).neox?.fsRevealInFinder?.(r.path)}>{isZh ? '在文件夹中显示' : 'Show'}</button>
                    <button type="button" className="nx-rs__btn is-sm is-primary" onClick={() => organize(r.path)}>{isZh ? (r.organized ? '重新整理' : '整理纪要') : (r.organized ? 'Organize again' : 'Write minutes')}</button>
                    <button type="button" className="nx-rs__btn is-sm is-danger" onClick={() => void removeRecording(r)} aria-label={isZh ? `删除「${baseName(r.path)}」` : `Delete ${baseName(r.path)}`}>{isZh ? '删除' : 'Delete'}</button>
                  </div>
                );
              })}
              {st.recent.length > 5 && (
                <button type="button" className="nx-rs__more" onClick={() => setShowAll((v) => !v)}>
                  {showAll ? (isZh ? '收起' : 'Show less') : (isZh ? `显示全部 ${st.recent.length} 段` : `Show all ${st.recent.length}`)}
                </button>
              )}
            </div>
          )}
          <p className="nx-rs__note">{isZh ? '边录边写进文件夹，关窗也不丢 · 录音时按 M 标重点' : 'Written to disk as you record · press M to mark key moments'}</p>
        </section>
      )}

      {/* ── 录音中 ── */}
      {(live || busy) && (
        <>
          <div className="nx-rs__controls">
            <button type="button" className="nx-rs__btn is-mark" onClick={() => addMark()} disabled={!live} title={isZh ? '标记重点 (M)' : 'Mark (M)'}>★ {isZh ? '标重点' : 'Mark'}<kbd>M</kbd></button>
            <button type="button" className="nx-rs__btn" onClick={togglePause} disabled={!live}>{st.phase === 'paused' ? (isZh ? '继续' : 'Resume') : (isZh ? '暂停' : 'Pause')}</button>
            <span className="nx-rs__spacer" />
            <button type="button" className="nx-rs__btn is-ghost" onClick={() => void finish('discard')} disabled={!live}>{isZh ? '放弃' : 'Discard'}</button>
            <button type="button" className="nx-rs__btn" onClick={() => void finish('save')} disabled={!live} title={isZh ? '结束, 只保存录音' : 'Stop & save'}>{isZh ? '只保存' : 'Save'}</button>
            <button type="button" className="nx-rs__btn is-primary" onClick={() => void finish('minutes')} disabled={!live} title={isZh ? '结束并整理会议纪要' : 'Stop & write minutes'}>{isZh ? '结束并整理' : 'Stop & write'}</button>
          </div>
          {/* 字幕区: 一条 40 高的栏 (字幕 / 重点 · 说话人 · 开关), 下面整块给字幕 */}
          <div className="nx-rs__bar">
            {st.liveCaptions ? (
              <div className="nx-rs__tabs" role="tablist">
                <button type="button" role="tab" aria-selected={tab === 'captions'} className={tab === 'captions' ? 'is-on' : ''} onClick={() => setTab('captions')}>{isZh ? '字幕' : 'Captions'}{st.captions.length > 0 && <em>{st.captions.length}</em>}</button>
                <button type="button" role="tab" aria-selected={tab === 'marks'} className={tab === 'marks' ? 'is-on' : ''} onClick={() => setTab('marks')}>{isZh ? '重点' : 'Marks'}{st.marks.length > 0 && <em>{st.marks.length}</em>}</button>
              </div>
            ) : (
              <span className="nx-rs__section">{isZh ? '重点' : 'Marks'}{st.marks.length > 0 && <em>{st.marks.length}</em>}</span>
            )}
            <span className="nx-rs__spacer" />
            {st.liveCaptions && (
              <div className="nx-rs__roles" role="radiogroup" aria-label={isZh ? '现在谁在说' : 'Who is speaking'}>
                {ROLES.map((r, i) => (
                  <button key={r} ref={(el) => { roleRefs.current[i] = el; }} type="button" role="radio" aria-checked={st.role === r} tabIndex={st.role === r ? 0 : -1}
                    title={isZh ? `现在说话的是${r} (${i + 1})` : `Speaking: ${r} (${i + 1})`}
                    className={`nx-rs__role ${ROLE_TONE[r]}${st.role === r ? ' is-on' : ''}`} onClick={() => setRole(r)} onKeyDown={(e) => onRoleKey(e, i)}>
                    {r}<kbd>{i + 1}</kbd>
                  </button>
                ))}
              </div>
            )}
            {CaptionSwitch}
          </div>
          {CaptionGate}
          {st.liveCaptions && tab === 'captions' ? (
            <ol className="nx-rs__caps" ref={capsRef}>
              {st.captions.length === 0 && !st.partial && <li className="nx-rs__empty">{isZh ? '开口说话, 字幕会出现在这里' : 'Captions will appear here'}</li>}
              {st.captions.map((c, i) => (
                <li key={i} className={`nx-rs__cap${markAt.has(Math.floor(c.at)) ? ' is-marked' : ''}`}>
                  <span className="nx-rs__at">{clock(c.at)}</span>
                  <span className={`nx-rs__who ${ROLE_TONE[c.role]}`}>{c.role}</span>
                  <span className="nx-rs__text">{c.text}</span>
                </li>
              ))}
              {st.partial && (
                <li className="nx-rs__cap is-partial">
                  <span className="nx-rs__at">{clock(st.secs)}</span>
                  <span className={`nx-rs__who ${ROLE_TONE[st.role]}`}>{st.role}</span>
                  <span className="nx-rs__text">{st.partial}</span>
                </li>
              )}
            </ol>
          ) : (
            <ol className="nx-rs__caps">
              {st.marks.length === 0 && <li className="nx-rs__empty">{isZh ? '关键处按「标记重点」或 M 键, 整理纪要时会重点写' : 'Press M at key moments'}</li>}
              {st.marks.map((m, i) => (
                <li key={i} className="nx-rs__cap is-marked is-mark-row">
                  <span className="nx-rs__at">{clock(m.at)}</span>
                  <span className="nx-rs__star">★</span>
                  <span className="nx-rs__text">{m.note || (isZh ? `第 ${i + 1} 处重点` : `Mark ${i + 1}`)}</span>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </div>
  );
};

export default RecorderSurfaceViewer;
