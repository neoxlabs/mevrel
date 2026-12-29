
import type { Message, MessageContentPart } from '../types/index.js';
import { isToolImageAttachmentMessage } from './imageToolResult.js';

const PLACEHOLDER_ZH = '[较早的图片已省略以节省上下文; 需要再看请重新截图、重新读取文件或请用户再发一次]';

/** 剥完之后至少留下的最近图片张数 */
export const KEEP_RECENT_IMAGES = 4;
/** 每满这么多张新图才往前推一次 (= 缓存每断一次换回的张数) */
export const STRIP_BATCH = 8;

/** null = 禁用 */
function readKeep(): number | null {
  const raw = process.env.NEOX_KEEP_IMAGE_TURNS;
  if (raw === undefined || raw === '') return KEEP_RECENT_IMAGES;
  if (/^(off|false|never|disable[d]?)$/i.test(raw.trim())) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n);
}

function isBase64ImagePart(part: MessageContentPart): boolean {
  return (
    !!part &&
    typeof part === 'object' &&
    (part as any).type === 'image_url' &&
    typeof (part as any).image_url?.url === 'string' &&
    (part as any).image_url.url.startsWith('data:image')
  );
}

export interface StripStaleImagesResult {
  messages: Message[];
  /** 被剥离的图片个数 */
  strippedImages: number;
  /** 估算释放的字节数(base64 字符串长度) */
  bytesFreed: number;
}

/** 全部 N 张里该剥最早的几张: 不到 KEEP+BATCH 不动, 之后每满 BATCH 张推进一批 */
export function staleImageCount(total: number, keep: number, batch: number): number {
  if (batch <= 0) return Math.max(0, total - keep);
  if (total < keep + batch) return 0;
  return Math.floor((total - keep) / batch) * batch;
}

/**
 * 把全部 base64 图片里最早的 S 张换成占位文本 (S 见 staleImageCount)。
 * 返回**新数组**(仅被改的消息是新对象, 其余原样引用), 绝不 mutate 入参。
 */
export function stripStaleImages(
  messages: Message[],
  opts: { keep?: number; batch?: number } = {},
): StripStaleImagesResult {
  const keep = opts.keep ?? readKeep();
  if (keep === null) return { messages, strippedImages: 0, bytesFreed: 0 };
  const batch = opts.batch ?? STRIP_BATCH;

  /* 当前这条用户消息 (不是工具图的合成附件) —— 里面的图不剥 */
  let currentUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]?.role === 'user' && !isToolImageAttachmentMessage(messages[i])) { currentUserIdx = i; break; }
  }

  const at: Array<[number, number]> = [];
  messages.forEach((m, i) => {
    const c = (m as any)?.content;
    if (!Array.isArray(c)) return;
    c.forEach((p: MessageContentPart, j: number) => { if (isBase64ImagePart(p)) at.push([i, j]); });
  });
  const victims = new Map<number, Set<number>>();
  for (const [i, j] of at.slice(0, staleImageCount(at.length, keep, batch))) {
    if (i === currentUserIdx) continue;
    if (!victims.has(i)) victims.set(i, new Set());
    victims.get(i)!.add(j);
  }
  if (victims.size === 0) return { messages, strippedImages: 0, bytesFreed: 0 };

  let strippedImages = 0;
  let bytesFreed = 0;
  const out = messages.slice();
  for (const [i, js] of victims) {
    const parts = (out[i] as any).content as MessageContentPart[];
    out[i] = {
      ...out[i],
      content: parts.map((p, j) => {
        if (!js.has(j)) return p;
        strippedImages += 1;
        bytesFreed += ((p as any).image_url.url as string).length;
        return { type: 'text', text: PLACEHOLDER_ZH } as MessageContentPart;
      }),
    } as Message;
  }
  return { messages: out, strippedImages, bytesFreed };
}

