import React from 'react';
import type { SurfaceKind } from '../../state/surfaceStore';

const F = { fill: 'currentColor', fillOpacity: 0.14, stroke: 'none' } as const;

const g = (body: React.ReactNode) => (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.6"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{body}</svg>
);

const page = 'M6.5 3h7.5l4.5 4.5V20a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1Z';

export const LAUNCHPAD_ICON: Partial<Record<SurfaceKind, React.ReactNode>> = {
  files: g(<>
    <path {...F} d="M3 8a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    <path d="M3 8a2 2 0 0 1 2-2h4.2l2 2H19a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" />
    <path d="M3 10.5h18" />
  </>),
  git: g(<>
    <circle {...F} cx="7" cy="5.5" r="2.3" /><circle {...F} cx="7" cy="18.5" r="2.3" /><circle {...F} cx="17" cy="9.5" r="2.3" />
    <circle cx="7" cy="5.5" r="2.3" /><circle cx="7" cy="18.5" r="2.3" /><circle cx="17" cy="9.5" r="2.3" />
    <path d="M7 7.8v8.4" /><path d="M7 7.8c0 3.4 3.4 4.2 7.7 2.4" />
  </>),
  web: g(<>
    <circle {...F} cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="9" />
    <path d="M12 3c2.6 2.4 3.9 5.4 3.9 9s-1.3 6.6-3.9 9c-2.6-2.4-3.9-5.4-3.9-9S9.4 5.4 12 3Z" />
    <path d="M3.5 9h17M3.5 15h17" />
  </>),
  terminal: g(<>
    <rect {...F} x="3" y="4.5" width="18" height="15" rx="3" /><rect x="3" y="4.5" width="18" height="15" rx="3" />
    <path d="m7.5 10 2.5 2-2.5 2" /><path d="M12.5 15h4" />
  </>),
  services: g(<>
    <rect {...F} x="4" y="4" width="16" height="6.5" rx="2" /><rect {...F} x="4" y="13.5" width="16" height="6.5" rx="2" />
    <rect x="4" y="4" width="16" height="6.5" rx="2" /><rect x="4" y="13.5" width="16" height="6.5" rx="2" />
    <path d="M7.5 7.25h.01M7.5 16.75h.01" strokeWidth="2.2" /><path d="M11 7.25h5.5M11 16.75h5.5" />
  </>),
  sheet: g(<>
    <rect {...F} x="4" y="4" width="16" height="16" rx="2.5" /><rect x="4" y="4" width="16" height="16" rx="2.5" />
    <path d="M4 9.5h16M4 14.5h16M10 4v16" />
  </>),
  docx: g(<>
    <path {...F} d={page} /><path d={page} /><path d="M14 3v4.5h4.5" />
    <path d="M9 12h6M9 15h6M9 18h3.5" />
  </>),
  pdf: g(<>
    <path {...F} d={page} /><path d={page} /><path d="M14 3v4.5h4.5" />
    <rect x="8.5" y="12.5" width="7" height="4.5" rx="1.2" fill="currentColor" fillOpacity="0.28" stroke="none" />
  </>),
  pptx: g(<>
    <rect {...F} x="3" y="4" width="18" height="12.5" rx="2.5" /><rect x="3" y="4" width="18" height="12.5" rx="2.5" />
    <path d="M12 16.5V20M8.5 20h7" /><path d="M8.5 12.5V10M12 12.5V8M15.5 12.5v-1.5" />
  </>),
  image: g(<>
    <rect {...F} x="3" y="5" width="18" height="14" rx="2.5" /><rect x="3" y="5" width="18" height="14" rx="2.5" />
    <circle cx="8.5" cy="10" r="1.6" /><path d="m3.5 17 5-4.5 4 3.5 3-2.5 5 4" />
  </>),
  plan: g(<>
    <rect {...F} x="4" y="4.5" width="16" height="15" rx="2.5" /><rect x="4" y="4.5" width="16" height="15" rx="2.5" />
    <path d="M4 9h16" /><path d="M8 13h6M8 16h3.5" />
  </>),
  todo: g(<>
    <rect {...F} x="4" y="4.5" width="5.5" height="5.5" rx="1.5" /><rect {...F} x="4" y="14" width="5.5" height="5.5" rx="1.5" />
    <rect x="4" y="4.5" width="5.5" height="5.5" rx="1.5" /><rect x="4" y="14" width="5.5" height="5.5" rx="1.5" />
    <path d="m5.4 7.3 1.2 1.2 2-2.2" /><path d="M12.5 7.25H20M12.5 16.75h5.5" />
  </>),
  agents: g(<>
    <circle {...F} cx="9" cy="8.5" r="3.2" /><circle {...F} cx="16.5" cy="9.5" r="2.5" />
    <circle cx="9" cy="8.5" r="3.2" /><circle cx="16.5" cy="9.5" r="2.5" />
    <path d="M3.5 19.5c.4-3.3 2.6-5.2 5.5-5.2s5.1 1.9 5.5 5.2" /><path d="M15.5 14.4c2.6-.3 4.5 1.4 5 4.6" />
  </>),
  hub: g(<>
    <circle {...F} cx="12" cy="12" r="3.4" /><circle cx="12" cy="12" r="3.4" />
    <circle cx="5" cy="5" r="1.9" /><circle cx="19" cy="5" r="1.9" /><circle cx="5" cy="19" r="1.9" /><circle cx="19" cy="19" r="1.9" />
    <path d="m6.4 6.4 3.2 3.2M17.6 6.4l-3.2 3.2M6.4 17.6l3.2-3.2M17.6 17.6l-3.2-3.2" />
  </>),
};
