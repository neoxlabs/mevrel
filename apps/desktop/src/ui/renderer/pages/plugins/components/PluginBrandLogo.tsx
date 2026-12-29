/**
 * PluginBrandLogo — 本地打包的真官方品牌 mark
 *
 *   跟 ProviderBrandLogo 同一套做法 (见那份文件头): 官方 logo 拉到本地
 *   `assets/plugin-logos/{name}.{png|svg}`, vite 编译时 bundle 成 URL。
 *   无 CDN 依赖、离线可用、形态是各家真 mark 而不是我化简的。
 *
 *   为什么按插件名查表而不是读清单里的 icon
 *   -------------------------------------
 *   清单的 `icon` 是**包内相对路径**, 而市场卡片在插件还没下载的时候就要显示 logo ——
 *   那时候包里的文件根本还不存在。所以官方插件走本地资产表, 第三方插件退回
 *   emoji / 首字母 monogram。将来市场支持 logo URL 时再补一条远程分支即可。
 *
 *   兜底顺序: 本地资产 → 市场 logo URL → 清单里的 emoji → 首字母 monogram。
 *   任何一环缺失都不该让卡片开天窗。
 */

import React, { useState } from 'react';
import { isDarkInvertOpaquePluginLogo, isDarkInvertPluginLogo, pluginLogoUrl } from '../pluginBrandAssets.js';

/** emoji 判定: 清单里的 icon 可能是 emoji 也可能是包内路径, 只有前者能直接渲染 */
function isEmoji(v?: string): boolean {
  if (!v) return false;
  if (v.includes('/') || v.includes('.')) return false;
  return [...v].length <= 3;
}

interface Props {
  /** 插件名, 用来查本地资产 */
  name: string;
  /** 清单里的 icon (emoji 时用作兜底) */
  icon?: string;
  size?: number;
}

const MONOGRAM_TONES: ReadonlyArray<{ bg: string; fg: string }> = [
  { bg: 'rgba(47, 107, 255, 0.14)', fg: '#2f6bff' },
  { bg: 'rgba(16, 185, 129, 0.14)', fg: '#059669' },
  { bg: 'rgba(139, 92, 246, 0.14)', fg: '#7c3aed' },
  { bg: 'rgba(245, 158, 11, 0.16)', fg: '#d97706' },
  { bg: 'rgba(236, 72, 153, 0.14)', fg: '#db2777' },
  { bg: 'rgba(14, 165, 233, 0.14)', fg: '#0284c7' },
  { bg: 'rgba(239, 68, 68, 0.14)', fg: '#dc2626' },
  { bg: 'rgba(99, 102, 241, 0.14)', fg: '#4f46e5' },
];

function toneForName(name: string): { bg: string; fg: string } {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return MONOGRAM_TONES[h % MONOGRAM_TONES.length];
}

export const PluginBrandLogo: React.FC<Props> = ({ name, icon, size = 28 }) => {
  const [broken, setBroken] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const localSrc = pluginLogoUrl(name);
  const darkInvert = isDarkInvertPluginLogo(name);
  const darkInvertOpaque = isDarkInvertOpaquePluginLogo(name);
  const remoteSrc = !localSrc && icon && /^https:\/\//i.test(icon) ? icon : undefined;
  const src = localSrc ?? remoteSrc;
  const tone = toneForName(name || '?');
  const monogramChar = (name || '?').replace(/^@[^/]+\//, '').charAt(0).toUpperCase() || '?';

  if (localSrc && !broken) {
    const cls = `neox-plugin-logo${darkInvert ? ' is-dark-invert' : ''}${darkInvertOpaque ? ' is-dark-invert-opaque' : ''}`;
    return (
      <span className={cls} style={{ width: size, height: size }}>
        <img
          src={localSrc}
          alt=""
          width={size}
          height={size}
          decoding="async"
          onError={() => setBroken(true)}
        />
      </span>
    );
  }

  if (remoteSrc && !broken) {
    /* 远程图标加载中或超时期间绝不开天窗: 底层常驻柔和色片 monogram, 加载完平滑淡入 */
    return (
      <span
        className="neox-plugin-logo is-monogram"
        style={{
          width: size,
          height: size,
          fontSize: Math.round(size * 0.42),
          background: loaded ? 'transparent' : tone.bg,
          color: tone.fg,
          position: 'relative',
        }}
      >
        {!loaded && <span aria-hidden="true">{monogramChar}</span>}
        <img
          src={remoteSrc}
          alt=""
          width={size}
          height={size}
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setBroken(true)}
          style={{
            position: 'absolute',
            inset: 0,
            opacity: loaded ? 1 : 0,
            transition: 'opacity 140ms ease',
          }}
        />
      </span>
    );
  }

  if (isEmoji(icon)) {
    return (
      <span
        className="neox-plugin-logo is-emoji"
        style={{ width: size, height: size, fontSize: Math.round(size * 0.56), background: tone.bg }}
        aria-hidden="true"
      >
        {icon}
      </span>
    );
  }

  return (
    <span
      className="neox-plugin-logo is-monogram"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.44),
        background: tone.bg,
        color: tone.fg,
      }}
      aria-hidden="true"
    >
      {monogramChar}
    </span>
  );
};
