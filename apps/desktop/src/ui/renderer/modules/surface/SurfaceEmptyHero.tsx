import React from 'react';
import { surfaceArt, useArtSet } from './surfaceArt';
import './surface-hero.css';

export interface SurfaceHeroAction {
  label: string;
  onClick: () => void;
  primary?: boolean;
  icon?: React.ReactNode;
  disabled?: boolean;
  title?: string;
}

export const SurfaceEmptyHero: React.FC<{
  kind: string;
  title: React.ReactNode;
  sub?: React.ReactNode;
  actions?: SurfaceHeroAction[];
  /** 主图右下角的小角标 (如浏览器品牌 + 运行状态) */
  badge?: React.ReactNode;
  artTitle?: string;
  className?: string;
  children?: React.ReactNode;
}> = ({ kind, title, sub, actions, badge, artTitle, className, children }) => {
  const art = surfaceArt(kind, useArtSet());
  return (
    <div className={`sfc-eh${className ? ` ${className}` : ''}`}>
      <div className="sfc-eh__art" title={artTitle}>
        {art ? <img src={art} alt="" draggable={false} /> : null}
        {badge ? <span className="sfc-eh__badge">{badge}</span> : null}
      </div>
      <h3 className="sfc-eh__title">{title}</h3>
      {sub ? <p className="sfc-eh__sub">{sub}</p> : null}
      {actions && actions.length > 0 && (
        <div className="sfc-eh__acts">
          {actions.map((a) => (
            <button
              key={a.label}
              type="button"
              className={`sfc-cta${a.primary ? ' is-primary' : ''}`}
              onClick={a.onClick}
              disabled={a.disabled}
              title={a.title}
            >
              {a.icon ? <span className="sfc-cta__icon" aria-hidden>{a.icon}</span> : null}
              <span>{a.label}</span>
            </button>
          ))}
        </div>
      )}
      {children}
    </div>
  );
};

export default SurfaceEmptyHero;
