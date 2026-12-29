import { describe, it, expect, afterEach } from 'vitest';
import { stripStaleImages, staleImageCount, KEEP_RECENT_IMAGES, STRIP_BATCH } from '../imageHistoryGuard.js';
import { buildImageAttachmentMessage } from '../imageToolResult.js';
import type { Message } from '../../types/index.js';

const img = (n: string): Message => ({
  role: 'user',
  content: [
    { type: 'text', text: `screenshot ${n}` },
    { type: 'image_url', image_url: { url: `data:image/png;base64,${'A'.repeat(1000)}` } },
  ],
} as Message);
const txt = (role: Message['role'], t: string): Message => ({ role, content: t } as Message);
const hasImage = (m: Message) => JSON.stringify(m.content).includes('data:image');

/* runner 真实的落法: tool 消息只留文字, 图拆成一条合成的 user 附件消息 */
function shotSteps(n: number, from = 0): Message[] {
  const out: Message[] = [];
  for (let k = from; k < from + n; k++) {
    out.push({ role: 'assistant', content: '', tool_calls: [{ id: `c${k}`, type: 'function', function: { name: 'screenshot', arguments: '{}' } }] } as unknown as Message);
    out.push({ role: 'tool', tool_call_id: `c${k}`, content: '[screenshot 返回了 1 张图片]' } as Message);
    out.push(buildImageAttachmentMessage('screenshot', [{ data: 'C'.repeat(600), mediaType: 'image/png', label: `${k}.png` }]));
  }
  return out;
}

describe('imageHistoryGuard.stripStaleImages', () => {
  afterEach(() => { delete process.env.NEOX_KEEP_IMAGE_TURNS; });

  it('staleImageCount: 不到 KEEP+BATCH 不动, 之后整批推进', () => {
    expect(staleImageCount(KEEP_RECENT_IMAGES + STRIP_BATCH - 1, KEEP_RECENT_IMAGES, STRIP_BATCH)).toBe(0);
    expect(staleImageCount(KEEP_RECENT_IMAGES + STRIP_BATCH, KEEP_RECENT_IMAGES, STRIP_BATCH)).toBe(STRIP_BATCH);
    expect(staleImageCount(KEEP_RECENT_IMAGES + 2 * STRIP_BATCH - 1, KEEP_RECENT_IMAGES, STRIP_BATCH)).toBe(STRIP_BATCH);
    expect(staleImageCount(KEEP_RECENT_IMAGES + 2 * STRIP_BATCH, KEEP_RECENT_IMAGES, STRIP_BATCH)).toBe(2 * STRIP_BATCH);
  });

  it('少量历史图不剥 (前缀不变)', () => {
    const msgs = [img('t1'), txt('assistant', 'a1'), img('t2'), txt('assistant', 'a2'), img('t3'), txt('assistant', 'a3'), txt('user', 'now')];
    const r = stripStaleImages(msgs);
    expect(r.strippedImages).toBe(0);
    expect(r.messages).toBe(msgs);
  });

  it('NEOX_KEEP_IMAGE_TURNS=off disables stripping', () => {
    process.env.NEOX_KEEP_IMAGE_TURNS = 'off';
    const msgs = [img('u'), ...shotSteps(40)];
    expect(stripStaleImages(msgs).messages).toBe(msgs);
  });

  it('does not mutate the input messages', () => {
    const msgs = [img('u'), ...shotSteps(20)];
    const before = JSON.stringify(msgs);
    stripStaleImages(msgs);
    expect(JSON.stringify(msgs)).toBe(before);
  });

  it('当前用户消息里用户自己发的图不剥', () => {
    const r = stripStaleImages([img('u'), ...shotSteps(30)]);
    expect(r.strippedImages).toBeGreaterThan(0);
    expect(hasImage(r.messages[0])).toBe(true);
  });

  it('历史只追加时, 每一步的请求都是上一步请求的前缀延伸, 只在批次边界变化', () => {
    const history: Message[] = [img('old-turn'), txt('assistant', 'ok'), txt('user', 'turn 2'), ...shotSteps(6),
      txt('assistant', 'done'), txt('user', 'turn 3')];
    let prev: Message[] | null = null;
    let breaks = 0;
    for (let k = 0; k < 40; k++) {
      history.push(...shotSteps(1, 100 + k));
      if (k === 20) history.push(txt('assistant', 'mid'), txt('user', 'turn 4'));
      const cur = stripStaleImages(history).messages;
      if (prev) {
        const same = prev.every((m, i) => JSON.stringify(m) === JSON.stringify(cur[i]));
        if (!same) breaks += 1;
      }
      prev = cur;
    }
    // 47 张图: 只在 12 / 20 / 28 / 36 / 44 张时各断一次, 不是每张断一次, 也不会把剥掉的放回来
    expect(breaks).toBeLessThanOrEqual(5);
  });

  it('剥掉的永远是最早的那些, 占位文字统一', () => {
    const r = stripStaleImages([txt('user', 'go'), ...shotSteps(13)]);
    expect(r.strippedImages).toBe(STRIP_BATCH);
    const imgs = r.messages.filter((m) => JSON.stringify(m.content).includes('screenshot 的返回') || hasImage(m));
    const flags = r.messages.filter((m) => m.role === 'user' && Array.isArray(m.content)).map(hasImage);
    expect(flags.slice(0, STRIP_BATCH).every((x) => !x)).toBe(true);
    expect(flags.slice(STRIP_BATCH).every((x) => x)).toBe(true);
    expect(imgs.length).toBeGreaterThan(0);
  });
});
