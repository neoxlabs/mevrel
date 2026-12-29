import React from 'react';

const S: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {children}
  </svg>
);

export const FA_ICON = {
  copyFile: <S><rect x="5.5" y="5.5" width="8" height="8" rx="1.8" /><path d="M10.5 5.5V4.3a1.8 1.8 0 0 0-1.8-1.8H4.3a1.8 1.8 0 0 0-1.8 1.8v4.4a1.8 1.8 0 0 0 1.8 1.8h1.2" /></S>,
  copyPath: <S><path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.2-2.2a2.6 2.6 0 0 0-3.7-3.7l-.8.8" /><path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.3 9a2.6 2.6 0 0 0 3.7 3.7l.8-.8" /></S>,
  reveal: <S><path d="M2.5 5A1.5 1.5 0 0 1 4 3.5h2.3l1.5 1.6H12A1.5 1.5 0 0 1 13.5 6.6V11A1.5 1.5 0 0 1 12 12.5H4A1.5 1.5 0 0 1 2.5 11Z" /></S>,
  rename: <S><path d="M10.4 3.1a1.65 1.65 0 0 1 2.4 2.4L5.9 12.4l-3.3.9.9-3.3Z" /><path d="M8.5 13.3h5" /></S>,
  terminal: <S><rect x="2.5" y="3" width="11" height="10" rx="2" /><path d="m5.3 6.3 1.9 1.7-1.9 1.7M8.7 9.9h2.1" /></S>,
  trash: <S><path d="M3 4.5h10M6.3 4.5V3.3a.8.8 0 0 1 .8-.8h1.8a.8.8 0 0 1 .8.8v1.2M4.3 4.5l.6 8a1.2 1.2 0 0 0 1.2 1h3.8a1.2 1.2 0 0 0 1.2-1l.6-8" /></S>,
  export: <S><path d="M8 9.5V2.5M5.3 5.2 8 2.5l2.7 2.7" /><path d="M3 9v2.6A1.9 1.9 0 0 0 4.9 13.5h6.2a1.9 1.9 0 0 0 1.9-1.9V9" /></S>,
  open: <S><path d="M9.5 2.5h4v4M13.5 2.5 8 8M12 9.5v2.2a1.8 1.8 0 0 1-1.8 1.8H4.3a1.8 1.8 0 0 1-1.8-1.8V5.8A1.8 1.8 0 0 1 4.3 4h2.2" /></S>,
} as const;
