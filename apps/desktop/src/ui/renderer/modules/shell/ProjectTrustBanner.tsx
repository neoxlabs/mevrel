/**
 * ProjectTrustBanner — Mevrel Apple Frost Glass Workspace Trust Pill
 *
 * Mounted inside an invisible `.nx-trust-anchor` wrapper so `.neox-shell__main > *`
 * (`border-radius: inherit !important`) never flattens the pill's rounded corners.
 */

import React, { useEffect, useState } from 'react';
import { dispatchHint } from '../../components/notifyEvents';

interface Props {
  workspacePath?: string | null;
  zh: boolean;
}

function isManagedWorkspacePath(ws: string, homedir?: string): boolean {
  const norm = ws.replace(/\\/g, '/').replace(/\/+$/, '');
  const home = (homedir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (home) {
    const work = `${home}/Mevrel/Work`;
    const pilot = `${home}/Mevrel/Pilot`;
    if (norm === work || norm.startsWith(`${work}/`) || norm === pilot || norm.startsWith(`${pilot}/`)) {
      return true;
    }
  }
  return false;
}

export const ProjectTrustBanner: React.FC<Props> = ({ workspacePath, zh }) => {
  const api = (window as any).neox;
  const [untrusted, setUntrusted] = useState(false);
  const [dismissedFor, setDismissedFor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const ws = (workspacePath || '').trim();
    if (!ws || isManagedWorkspacePath(ws, api?.osInfo?.homedir) || typeof api?.trustCheck !== 'function') {
      setUntrusted(false);
      return;
    }
    let alive = true;
    void api.trustCheck(ws).then((res: any) => {
      if (!alive) return;
      const trusted = res === true || res?.trusted === true;
      setUntrusted(!trusted);
    }).catch(() => {
      if (alive) setUntrusted(false);
    });
    return () => { alive = false; };
  }, [api, workspacePath]);

  const ws = (workspacePath || '').trim();
  if (!ws || !untrusted || dismissedFor === ws) return null;

  const folderName = ws.split(/[\\/]/).filter(Boolean).pop() || ws;

  const handleTrust = async () => {
    setBusy(true);
    try {
      await api?.trustAdd?.(ws, 'desktop-banner');
      setUntrusted(false);
      dispatchHint(zh ? `已信任项目「${folderName}」` : `Trusted workspace "${folderName}"`, 'success');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="nx-trust-anchor" aria-live="polite">
      <div className="nx-trust-pill" role="status">
        <span className="nx-trust-pill__icon" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2.5 4.5 5.5v5.8c0 5 3.2 9.5 7.5 10.7 4.3-1.2 7.5-5.7 7.5-10.7V5.5L12 2.5Z" />
            <path d="M12 8.5v4" />
            <circle cx="12" cy="15.5" r="0.65" fill="currentColor" stroke="none" />
          </svg>
        </span>
        <span className="nx-trust-pill__text" title={ws}>
          {zh ? `未信任「${folderName}」· 受限只读模式` : `Untrusted "${folderName}" · Restricted mode`}
        </span>
        <div className="nx-trust-pill__actions">
          <button
            type="button"
            className="nx-trust-pill__primary"
            disabled={busy}
            onClick={() => { void handleTrust(); }}
          >
            {zh ? '信任项目' : 'Trust'}
          </button>
          <button
            type="button"
            className="nx-trust-pill__dismiss"
            title={zh ? '保持受限' : 'Keep restricted'}
            aria-label={zh ? '保持受限' : 'Keep restricted'}
            onClick={() => setDismissedFor(ws)}
          >
            <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M4.5 4.5 11.5 11.5M11.5 4.5 4.5 11.5" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
};

export default ProjectTrustBanner;
