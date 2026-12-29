import React, { useEffect, useSyncExternalStore } from 'react';
import { getRecorder, subscribeRecorder } from './recorderStore';
import { useI18n } from '../../hooks/useI18n';
import './live-recorder.css';

export function openRecorderSurface(): void {
  window.dispatchEvent(new CustomEvent('neox:open-surface', {
    detail: {
      kind: 'recorder',
      title: '会议录音',
      source: { type: 'inline', content: '', mime: 'text/plain' },
      metadata: { singleton: true },
      byUser: true,
    },
  }));
}

const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  return `${h ? `${h}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** 只管「打开录音台」事件; 录音中的胶囊并进顶栏中间的岛 (RecordingChip, 由 ClayIsland 渲染) */
export const LiveRecorderHost: React.FC = () => {
  useEffect(() => {
    const on = () => openRecorderSurface();
    window.addEventListener('neox:live-recording', on);
    return () => window.removeEventListener('neox:live-recording', on);
  }, []);
  return null;
};

/** 岛旁边的录音胶囊: ● 12:30 ★2 —— 用户切走 / 收起右栏也知道还在录, 点一下回录音台 */
export const RecordingChip: React.FC = () => {
  const { isZh } = useI18n();
  const st = useSyncExternalStore(subscribeRecorder, getRecorder, getRecorder);
  if (st.phase !== 'recording' && st.phase !== 'paused') return null;
  const paused = st.phase === 'paused';
  return (
    <button type="button" className={`nx-recpill${paused ? ' is-paused' : ''}`} onClick={openRecorderSurface}
      title={isZh ? (paused ? '录音已暂停 · 回到录音台' : '正在录音 · 回到录音台') : 'Back to the recorder'}
      aria-label={isZh ? (paused ? '录音已暂停' : '正在录音') : (paused ? 'Recording paused' : 'Recording')}>
      <span className="nx-recpill__dot" aria-hidden />
      <span className="nx-recpill__time">{clock(st.secs)}</span>
      {st.marks.length > 0 && <span className="nx-recpill__marks">★{st.marks.length}</span>}
    </button>
  );
};

export default LiveRecorderHost;
