/**
 * SeenImagesView — 模型看过的图 (读图片 / PDF 页 / 视频 Contact Sheet / 浏览器截图)。
 *
 * 2+ 张图自动合并为一张 Codex 风格的统一接触表拼图卡 (Contact Sheet Mosaic):
 * 紧凑无碎边网格 + 角标编号/时间戳 + 点击进入支持 ←/→ 切帧与底栏胶片带的灯箱,
 * 并支持一键切回平铺缩略图视图。
 */
import React, { useMemo, useState } from 'react';
import { useI18n } from '../../../hooks/useI18n';
import { assetUrl } from './ImageResultView';
import { Lightbox } from './attachments';
import './seen-images-mosaic.css';

export interface SeenImage { path: string; label?: string }

const MOSAIC_MAX_CELLS = 12;

function cleanLabel(img: SeenImage): string {
  return (img.label || '').replace(/\s*\([^()]*\)\s*$/, '').trim() || img.path.split(/[\\/]/).pop() || '';
}

function mosaicCols(count: number): 2 | 3 | 4 {
  if (count <= 4) return 2;
  if (count <= 9) return 3;
  return 4;
}

export const SeenImagesView: React.FC<{ images: SeenImage[]; compact?: boolean }> = ({ images, compact }) => {
  const { isZh } = useI18n();
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [missing, setMissing] = useState<Record<string, boolean>>({});
  const [layout, setLayout] = useState<'mosaic' | 'strip'>('mosaic');

  const gallery = useMemo(
    () => images.map((img) => ({ src: assetUrl(img.path), name: cleanLabel(img) })),
    [images],
  );

  const useMosaic = !compact && images.length >= 2 && layout === 'mosaic';

  if (useMosaic) {
    const shown = images.slice(0, MOSAIC_MAX_CELLS);
    const overflow = Math.max(0, images.length - shown.length);
    const cols = mosaicCols(shown.length);
    return (
      <div className="atl-seen-mosaic" data-count={images.length}>
        <div className={`atl-seen-mosaic__grid cols-${cols}`}>
          {shown.map((img, i) => {
            const name = cleanLabel(img);
            const isLastOverflow = overflow > 0 && i === shown.length - 1;
            if (missing[img.path]) {
              return (
                <div key={`${img.path}-${i}`} className="atl-seen__miss" title={img.path}>
                  {isZh ? '无法加载' : 'Unavailable'}{name ? ` · ${name}` : ''}
                </div>
              );
            }
            return (
              <button
                key={`${img.path}-${i}`}
                type="button"
                className="atl-seen-mosaic__cell"
                title={name}
                onClick={(e) => { e.stopPropagation(); setOpenIdx(i); }}
              >
                <img
                  src={assetUrl(img.path)}
                  alt={name}
                  loading="lazy"
                  draggable={false}
                  onError={() => setMissing((s) => ({ ...s, [img.path]: true }))}
                />
                <span className="atl-seen-mosaic__badge">{`#${i + 1}${name ? ` · ${name}` : ''}`}</span>
                {isLastOverflow && <span className="atl-seen-mosaic__more">+{overflow}</span>}
              </button>
            );
          })}
        </div>
        <div className="atl-seen-mosaic__foot">
          <span>
            {isZh
              ? `拼图接触表 · ${images.length} 张 · 点击任意帧放大`
              : `Contact sheet · ${images.length} frames · click any to inspect`}
          </span>
          <button
            type="button"
            className="atl-seen-mosaic__mode"
            onClick={(e) => { e.stopPropagation(); setLayout('strip'); }}
          >
            {isZh ? '分张显示' : 'Split'}
          </button>
        </div>
        {openIdx !== null && gallery[openIdx] && (
          <Lightbox
            src={gallery[openIdx]!.src}
            name={gallery[openIdx]!.name}
            gallery={gallery}
            initialIndex={openIdx}
            onClose={() => setOpenIdx(null)}
          />
        )}
      </div>
    );
  }

  const single = images.length === 1 && !compact;
  return (
    <div className={`atl-seen${single ? ' is-single' : ''}${compact ? ' is-compact' : ''}`}>
      {images.map((img, i) => {
        const name = cleanLabel(img);
        if (missing[img.path]) {
          return (
            <div key={`${img.path}-${i}`} className="atl-seen__miss" title={img.path}>
              {isZh ? '这台电脑上看不到这张图' : 'Image not available on this computer'}{name ? ` · ${name}` : ''}
            </div>
          );
        }
        return (
          <button
            key={`${img.path}-${i}`}
            type="button"
            className="atl-seen__item"
            title={name}
            onClick={(e) => { e.stopPropagation(); setOpenIdx(i); }}
          >
            <img
              src={assetUrl(img.path)}
              alt={name}
              loading="lazy"
              draggable={false}
              onError={() => setMissing((s) => ({ ...s, [img.path]: true }))}
            />
            {!compact && name && <span className="atl-seen__label">{name}</span>}
          </button>
        );
      })}
      {!compact && images.length >= 2 && (
        <button
          type="button"
          className="atl-seen-mosaic__mode"
          onClick={(e) => { e.stopPropagation(); setLayout('mosaic'); }}
        >
          {isZh ? '合并拼图' : 'Merge grid'}
        </button>
      )}
      {openIdx !== null && gallery[openIdx] && (
        <Lightbox
          src={gallery[openIdx]!.src}
          name={gallery[openIdx]!.name}
          gallery={gallery}
          initialIndex={openIdx}
          onClose={() => setOpenIdx(null)}
        />
      )}
    </div>
  );
};
