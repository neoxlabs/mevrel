import React, { useEffect, useRef, useState } from 'react';
import { absoluteToAssetUrl } from '../../../shared/assetUrlPath';

const clock = (sec: number) => {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

let playing: HTMLAudioElement | null = null;

export const RecordingPlayer: React.FC<{ path: string; seconds: number; marks?: number[]; zh: boolean }> = ({ path, seconds, marks = [], zh }) => {
  const ref = useRef<HTMLAudioElement | null>(null);
  const [on, setOn] = useState(false);
  const [t, setT] = useState(0);
  const [dur, setDur] = useState(seconds);
  const [err, setErr] = useState(false);

  useEffect(() => () => { if (playing === ref.current) playing = null; ref.current?.pause(); }, []);

  const toggle = () => {
    const a = ref.current;
    if (!a) return;
    if (a.paused) {
      if (playing && playing !== a) playing.pause();
      playing = a;
      void a.play().catch(() => setErr(true));
    } else a.pause();
  };
  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = ref.current;
    if (!a || !dur) return;
    const r = e.currentTarget.getBoundingClientRect();
    a.currentTime = Math.max(0, Math.min(dur, ((e.clientX - r.left) / r.width) * dur));
    setT(a.currentTime);
  };

  return (
    <div className={`nx-rp${on ? ' is-on' : ''}`}>
      <audio
        ref={ref}
        src={absoluteToAssetUrl(path)}
        preload="metadata"
        onPlay={() => setOn(true)}
        onPause={() => setOn(false)}
        onEnded={() => { setOn(false); setT(0); }}
        onTimeUpdate={(e) => setT(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) setDur(e.currentTarget.duration); }}
        onError={() => setErr(true)}
      />
      <button type="button" className="nx-rp__btn" onClick={toggle} disabled={err} aria-label={on ? (zh ? '暂停' : 'Pause') : (zh ? '播放' : 'Play')}>
        {on
          ? <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden><rect x="2.5" y="2" width="2.6" height="8" rx="0.8" fill="currentColor" /><rect x="6.9" y="2" width="2.6" height="8" rx="0.8" fill="currentColor" /></svg>
          : <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden><path d="M3.5 2.2v7.6a.6.6 0 0 0 .9.5l6-3.8a.6.6 0 0 0 0-1L4.4 1.7a.6.6 0 0 0-.9.5Z" fill="currentColor" /></svg>}
      </button>
      <div className="nx-rp__bar" onClick={seek} role="slider" aria-label={zh ? '播放进度' : 'Progress'} aria-valuemin={0} aria-valuemax={Math.round(dur)} aria-valuenow={Math.round(t)}>
        <i style={{ transform: `scaleX(${dur ? Math.min(1, t / dur) : 0})` }} />
        {marks.map((m, i) => <b key={i} style={{ left: `${dur ? Math.min(100, (m / dur) * 100) : 0}%` }} title={zh ? `重点 ${clock(m)}` : clock(m)} />)}
      </div>
      <span className="nx-rp__time">{err ? (zh ? '播放不了' : 'Error') : `${clock(t)} / ${clock(dur)}`}</span>
    </div>
  );
};

export default RecordingPlayer;
