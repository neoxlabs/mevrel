import { describe, it, expect, afterEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AskUserView } from '../modules/agent-timeline/cells/AskUserView';
import { setAskDockShown } from '../modules/agent-timeline/askDockPresence';

vi.mock('../hooks/useAgentModeVariant', () => ({
  useAgentModeVariant: () => ({ isCode: false }),
}));

const RID = 'req-1';
const Q = '先做 A 还是先做 B?';
const OPTS = [{ label: '先做 A' }, { label: '先做 B' }];

function render(props: Record<string, unknown>) {
  return renderToStaticMarkup(React.createElement(AskUserView, props as never));
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

const waitingProps = {
  requestId: RID,
  status: 'waiting',
  questions: [{ question: Q, options: OPTS }],
};

afterEach(() => setAskDockShown(null));

describe('ask 卡与药丸的分工', () => {
  it('药丸没接管时: 卡片是完整的, 选项点得到', () => {
    setAskDockShown(null);
    const t = text(render(waitingProps));
    expect(t, '问题原文必须在').toContain(Q);
    expect(t, '选项必须在 —— 药丸不在时这里是唯一能答的地方').toContain('先做 A');
    expect(t).toContain('先做 B');
  });

  /* 11-05 (48d5e8ce1) 再收: 卡片体内那行「等你选择 在下方输入框上作答」去掉了 —— 这一步的行头
   * (TimelineStep) 已经写着「询问 · 问题 · 等你回答」, 再挂一行是同一件事说第二遍。
   * 所以"流水不断"现在由行头那颗「等你回答」状态标保证, 下面一并钉住它。 */
  it('药丸接管时: 卡片体让位, 不再重复摆一份选项', () => {
    setAskDockShown(RID);
    const t = text(render(waitingProps));
    expect(t, '让位后不该再有第二份选项').not.toContain('先做 A');
    expect(t, '让位后不该再有第二份选项').not.toContain('先做 B');
  });

  it('timeline 流水不能断: 等你回答时行头仍有「等你回答」状态标', () => {
    const src = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), '../modules/agent-timeline/TimelineStep.tsx'),
      'utf8',
    );
    expect(src).toMatch(/isWaitingAskStep\(step\)\s*\?\s*\{\s*text:\s*isZh \? '等你回答'/);
  });

  it('药丸接管的是别的 ask 时, 这张卡照常完整', () => {
    setAskDockShown('req-other');
    const t = text(render(waitingProps));
    expect(t, '接管的不是它, 不许让位').toContain('先做 A');
  });

  it('已收尾的卡不受药丸接管影响', () => {
    setAskDockShown(RID);
    const t = text(render({
      requestId: RID,
      status: 'answered',
      questions: [{ question: Q, options: OPTS, answer: '先做 A' }],
    }));
    expect(t).toContain('已回答');
    expect(t).toContain('先做 A');
  });
});
