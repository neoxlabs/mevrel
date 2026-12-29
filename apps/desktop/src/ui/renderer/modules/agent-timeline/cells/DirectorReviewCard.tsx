/**
 * 换家审查结果卡 (I-06): 头一行 = 审查人 logo · 第几轮 · 高 / 中 / 低 三段条; 下面每条意见一行 (级别点 · 文件 · 一句话);
 *   底部一行下一步 (通过 / 退回作者 / 交给你)。点文件名在编辑区打开。
 */

import React from 'react';
import type { DirectorReviewCardData } from '../types';
import { hubLogo, HUB_NAME } from '../../agentHub/hubLogos';
import { useI18n } from '../../../hooks/useI18n';
import './director-lineup.css';

const LV = { high: { zh: '高', en: 'High' }, medium: { zh: '中', en: 'Med' }, low: { zh: '低', en: 'Low' } } as const;
const VENDOR_HUB: Record<string, string> = { codex: 'codex', claude: 'claude_code', antigravity: 'antigravity', agy: 'antigravity', gemini: 'antigravity', kimi: 'kimi_code' };
const hub = (s?: string) => (s ? VENDOR_HUB[s.toLowerCase()] ?? s.toLowerCase() : '');

function openFile(file: string, line?: number) {
  /* 跟 Markdown 里点路径同一条路 (neox:open-path), 带行号写成 file:line */
  try { window.dispatchEvent(new CustomEvent('neox:open-path', { detail: { path: line ? `${file}:${line}` : file } })); } catch { /* ignore */ }
}

export const DirectorReviewCard: React.FC<{ card: DirectorReviewCardData }> = ({ card }) => {
  const { isZh: zh } = useI18n();
  const count = { high: 0, medium: 0, low: 0 };
  for (const f of card.findings) count[f.level] += 1;
  const total = Math.max(1, card.findings.length);
  const logo = hubLogo(hub(card.reviewer));
  const name = (HUB_NAME as Record<string, string>)[hub(card.reviewer)] ?? card.reviewer;
  const verdict = card.verdict === 'pass' ? (zh ? '通过' : 'Passed') : card.verdict === 'rework' ? (zh ? '退回修改' : 'Back to author') : (zh ? '交给你定' : 'Your call');

  return (
    <div className={`nx-dl nx-rv is-${card.verdict}`}>
      <div className="nx-dl-hd">
        {logo && <img className="nx-dl-logo" src={logo} alt="" draggable={false} data-hub-logo={hub(card.reviewer)} />}
        <b className="nx-dl-who">{name}</b>
        <span className="nx-dl-size">{zh ? `第 ${card.round} 轮` : `Round ${card.round}`}</span>
        <span className="nx-rv-bar" title={`${zh ? '高' : 'High'} ${count.high} · ${zh ? '中' : 'Med'} ${count.medium} · ${zh ? '低' : 'Low'} ${count.low}`}>
          <i className="is-high" style={{ width: `${(count.high / total) * 100}%` }} />
          <i className="is-medium" style={{ width: `${(count.medium / total) * 100}%` }} />
          <i className="is-low" style={{ width: `${(count.low / total) * 100}%` }} />
        </span>
        <span className="nx-rv-verdict">{verdict}</span>
      </div>
      {card.findings.length > 0 && (
        <ol className="nx-dl-rows">
          {card.findings.map((f, i) => (
            <li key={i} className="nx-dl-row nx-rv-row" style={{ animationDelay: `${i * 30}ms` }}>
              <span className={`nx-rv-lv is-${f.level}`}>{zh ? LV[f.level].zh : LV[f.level].en}</span>
              {f.file && (
                <button type="button" className="nx-rv-file" onClick={() => openFile(f.file!, f.line)} title={f.file}>
                  {f.file.split(/[\\/]/).pop()}{f.line ? `:${f.line}` : ''}
                </button>
              )}
              <span className="nx-rv-text" title={f.text}>{f.text}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
};

export default DirectorReviewCard;
