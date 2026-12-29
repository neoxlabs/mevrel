/* ============================================================
 * UserCell — 用户消息气泡 (设计文档 §6.2)
 *   从 MessageRow.tsx 抽出 (Phase 3.7).
 *
 *   独有特性:
 *   - 文字超过 140px 高度时 clamp + "Show more / less" 按钮
 *   - header hover 出现 编辑并重发 + 复制
 *   - footer 始终显示 时间 + 复制 + 编辑
 *
 *   不处理: streaming / typing / cursor — 用户消息永不 streaming.
 *   系统消息 (background-task-notification / agent-completion / scheduled-wakeup) 已被
 *   MessageRow router 在更早的阶段路由到对应 cell, 不会到这里.
 * ============================================================ */

import React, { useEffect, useRef, useState } from 'react';
import type { TimelineMessage } from '../types';
import TimelineTextRenderer from '../TimelineTextRenderer';
import { MessageAttachmentChip, Lightbox } from './attachments';
import { useI18n } from '../../../hooks/useI18n';
import { redactionLabels } from '../../../utils/piiFilter';
import './redactedTag.css';
import {
  FooterCopyButton,
  FooterEditButton,
  FooterForkButton,
  FooterRewindButton,
} from './messageButtons';

interface Props {
  message: TimelineMessage;
}

const CLAMP_HEIGHT_PX = 228;


const HAS_RICH_CARD = /^\s*```neox(-card)?\b/m;

/** Skydive 注入到聊天里的系统指令前缀: 提取标签与用户真实说的话，避免在气泡里泄漏整段系统提示词 */
function parseSkydivePrompt(raw: string): { modeLabel: string; utterance: string } | null {
  const m = raw.trim().match(/^【Skydive\s+([^】]+)】[\s\S]*?(?:回答|说明|汇报结果)：\s*([\s\S]*)$/);
  if (!m) return null;
  return { modeLabel: m[1].trim(), utterance: m[2].trim() };
}

export const UserCell: React.FC<Props> = ({ message }) => {
  const { isZh } = useI18n();
  const [lightbox, setLightbox] = useState<{ src: string; name?: string; size?: number } | null>(null);
  const [textExpanded, setTextExpanded] = useState(false);
  const [showRawSkydive, setShowRawSkydive] = useState(false);
  const [textOverflows, setTextOverflows] = useState(false);
  const textRef = useRef<HTMLDivElement>(null);
  const skydiveParsed = message.text ? parseSkydivePrompt(message.text) : null;
  const displayText = skydiveParsed && !showRawSkydive
    ? (skydiveParsed.utterance || message.text || '')
    : (message.text || '');

  useEffect(() => {
    const el = textRef.current;
    if (!el) return;
    if (HAS_RICH_CARD.test(displayText)) { setTextOverflows(false); return; }
    setTextOverflows(el.scrollHeight > CLAMP_HEIGHT_PX + 4);
  }, [displayText]);

  const hasAttachments = !!(message.attachments && message.attachments.length > 0);
  if (!(message.text || '').trim() && !hasAttachments) {
    return null;
  }
  const imagesBack = (): Array<{ name?: string; data: string }> => (message.attachments ?? [])
    .filter((a) => a.kind === 'image' && typeof a.data === 'string' && a.data.startsWith('data:'))
    .map((a) => ({ name: a.name, data: a.data! }));

  return (
    <div className="atl-msg is-user" data-turn-msg-id={message.id}>
      <span className="atl-msg__rail" aria-hidden="true" />
      <div className="atl-msg__body">
        <div className="atl-msg__meta">
          <span className="atl-msg__role">{isZh ? '你' : 'You'}</span>
          {message.injectionPending && (
            <span role="status" aria-live="polite">{isZh ? '插话待处理' : 'Insertion pending'}</span>
          )}
        </div>
        {message.attachments && message.attachments.length > 0 && (
          /* 12-12: 6 张试卷照片按 115×160 铺开换成两行, 第 6 张孤零零一行、半屏都是图 ——
           * 3 张及以上缩成一排小方块, 点开看大图 */
          <div className={`atl-msg__attach${message.attachments.filter((a) => a.kind === 'image').length >= 3 ? ' is-many' : ''}`}>
            {message.attachments.map((a) => (
              <MessageAttachmentChip key={a.id} att={a} onPreview={(url) => setLightbox({ src: url, name: a.name, size: a.size })} />
            ))}
          </div>
        )}
        {message.text && (
          <div className="atl-msg__text atl-msg__text--user">
            <div
              ref={textRef}
              className={textOverflows && !textExpanded ? 'atl-msg__text-clamp' : undefined}
            >
              <div className="atl-msg__plain">
                {skydiveParsed && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 5,
                      marginRight: 6,
                      padding: '1px 7px',
                      borderRadius: 999,
                      fontSize: 11,
                      fontWeight: 500,
                      verticalAlign: '1px',
                      background: 'color-mix(in srgb, var(--neox-primary-600, #2f6bff) 12%, transparent)',
                      color: 'var(--neox-primary-600, #2f6bff)',
                    }}
                  >
                    Skydive · {skydiveParsed.modeLabel}
                  </span>
                )}
                {displayText}
                {skydiveParsed && (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); setShowRawSkydive((v) => !v); }}
                    style={{
                      marginLeft: 8,
                      padding: 0,
                      border: 0,
                      background: 'none',
                      color: 'var(--neox-fg-hint, #8c8c8c)',
                      fontSize: 11,
                      cursor: 'pointer',
                    }}
                  >
                    {showRawSkydive ? (isZh ? '收起提示' : 'Hide prompt') : (isZh ? '原提示' : 'Prompt')}
                  </button>
                )}
              </div>
            </div>
            {textOverflows && (
              <button
                type="button"
                className="atl-msg__showmore"
                onClick={(e) => { e.stopPropagation(); setTextExpanded(v => !v); }}
              >
                {textExpanded ? (isZh ? '收起' : 'Show less') : (isZh ? '展开全部' : 'Show more')} {textExpanded ? '▴' : '▾'}
              </button>
            )}
          </div>
        )}
        {(message.text || hasAttachments) && (
          <div className="atl-msg__footer atl-msg__footer--user">
            {/* 发送前抹掉了密码 / 密钥 (D-08): 标处数, 种类在悬浮里; 「原样发送」= 回到这条之前不抹再发一次 */}
            {message.redactions && message.redactions.count > 0 && message.text && (
              <span className="atl-redacted">
                <span
                  className="atl-redacted__tag"
                  title={(isZh ? '发给模型前已隐藏: ' : 'Hidden before sending: ') + redactionLabels(message.redactions.kinds, isZh).join(isZh ? '、' : ', ')}
                >
                  <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect x="3.5" y="7" width="9" height="6.5" rx="1.5" /><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" />
                  </svg>
                  {isZh ? `已隐藏 ${message.redactions.count} 处` : `${message.redactions.count} hidden`}
                </span>
                <button
                  type="button"
                  className="atl-redacted__undo"
                  onClick={() => {
                    window.dispatchEvent(new CustomEvent('neox:message:send-unredacted', {
                      detail: { entryId: message.id, text: message.text ?? '' },
                    }));
                  }}
                >
                  {isZh ? '原样发送' : 'Send as typed'}
                </button>
              </span>
            )}
            {message.timestamp && <span className="atl-msg__footer-time">{message.timestamp}</span>}
            {message.text && <FooterCopyButton text={skydiveParsed ? (skydiveParsed.utterance || message.text) : message.text} />}
            <FooterEditButton onEdit={() => {
              window.dispatchEvent(new CustomEvent('neox:composer:edit-message', {
                detail: { entryId: message.id, text: skydiveParsed ? (skydiveParsed.utterance || message.text || '') : (message.text ?? ''), images: imagesBack() },
              }));
            }} />
            <FooterRewindButton onRewind={() => {
              window.dispatchEvent(new CustomEvent('neox:message:rewind', {
                detail: { entryId: message.id, text: message.text, images: imagesBack() },
              }));
            }} />
            <FooterForkButton entryId={message.id} />
          </div>
        )}
      </div>
      {lightbox && <Lightbox src={lightbox.src} name={lightbox.name} size={lightbox.size} onClose={() => setLightbox(null)} />}
    </div>
  );
};
