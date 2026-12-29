
/** 认得的图片魔数 → mime。base64 前几个字符就能判, 不用解码。 */
const B64_MAGIC: Array<[RegExp, string]> = [
  [/^iVBORw0KGgo/, 'image/png'],
  [/^\/9j\//, 'image/jpeg'],
  [/^R0lGOD/, 'image/gif'],
  [/^UklGR/, 'image/webp'],
  [/^Qk/, 'image/bmp'],
];

/** 看起来像 base64 图片数据 (够长 + 只有 base64 字符)。 */
function looksLikeBareBase64(s: string): boolean {
  if (s.length < 32) return false;
  return /^[A-Za-z0-9+/\r\n]+={0,2}$/.test(s);
}

/**
 * 归一 image_url.url:
 *   · `data:` / `http(s):` / `blob:` → 原样返回 (已经是协议认得的形状);
 *   · 裸 base64 → 按魔数补 `data:<mime>;base64,` 前缀 (认不出魔数时用 fallback);
 *   · 其余 (空串 / 本地路径 / 乱码) → 原样返回, 让上游给出准确的错误。
 *     我们不猜, 也不静默丢弃 —— 上游的 400 是准确信息, 我们的猜测不是。
 */
export function normalizeImageUrl(url: string, fallbackMime = 'image/png'): string {
  if (typeof url !== 'string' || url.length === 0) return url;
  const bad = /^data:([^;,]*);base64,/i.exec(url);
  if (bad && !/^image\/[\w.+-]+$/i.test(bad[1])) {
    const data = url.slice(bad[0].length);
    const mime = B64_MAGIC.find(([re]) => re.test(data))?.[1];
    if (mime) return `data:${mime};base64,${data}`;
  }
  if (/^(data:|https?:|blob:)/i.test(url)) return url;
  if (!looksLikeBareBase64(url)) return url;
  const mime = B64_MAGIC.find(([re]) => re.test(url))?.[1] ?? fallbackMime;
  return `data:${mime};base64,${url}`;
}

/* 上游只收这四种; 字节必须以完整文件头开头。PNG 比满 8 字节 —— `adb shell` 把 \n 改成 \r\n
 * 的坏图前 4 字节照样是 89 50 4E 47。 */
const BYTE_SIGNATURES: Array<[number[], string]> = [
  [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'image/png'],
  [[0xff, 0xd8, 0xff], 'image/jpeg'],
  [[0x47, 0x49, 0x46, 0x38], 'image/gif'],
];
const SALVAGE_SCAN_BYTES = 4096;

function mimeAt(buf: Buffer, i: number): string | null {
  for (const [sig, mime] of BYTE_SIGNATURES) {
    if (i + sig.length <= buf.length && sig.every((b, k) => buf[i + k] === b)) return mime;
  }
  if (i + 12 <= buf.length && buf.toString('latin1', i, i + 4) === 'RIFF' && buf.toString('latin1', i + 8, i + 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

export type ImageDataCheck =
  | { ok: true; url: string }
  | { ok: false; head: string };

export function checkImageDataUrl(url: string): ImageDataCheck {
  const m = /^data:([^;,]*);base64,/i.exec(url);
  if (!m) return { ok: true, url };
  const b64 = url.slice(m[0].length);
  /* 只解开头一段就够判 (base64 4 字符 = 3 字节) */
  const head = Buffer.from(b64.slice(0, Math.ceil((SALVAGE_SCAN_BYTES + 16) / 3) * 4), 'base64');
  const mime0 = mimeAt(head, 0);
  if (mime0) return { ok: true, url: mime0 === m[1].toLowerCase() ? url : `data:${mime0};base64,${b64}` };
  const limit = Math.min(head.length, SALVAGE_SCAN_BYTES);
  for (let i = 1; i < limit; i++) {
    const mime = mimeAt(head, i);
    if (mime) {
      const fixed = Buffer.from(b64, 'base64').subarray(i).toString('base64');
      return { ok: true, url: `data:${mime};base64,${fixed}` };
    }
  }
  return { ok: false, head: head.subarray(0, 24).toString('latin1').replace(/[^\x20-\x7e]/g, '.') };
}

export function invalidImageNote(head: string): string {
  return `[图片已省略: 数据不是有效的 PNG / JPEG / GIF / WEBP (开头 "${head}"), 需要的话请重新生成这张图]`;
}

/**
 * 就地归一一条消息里所有 image_url 块 —— 只在需要改时返回新对象, 否则原样引用
 * (发线路径每轮都会走, 不该无谓地复制整个历史)。绝不 mutate 入参。
 * 字节不是合法图片的块换成一条 text (见 checkImageDataUrl)。
 */
export function normalizeImagePartsInContent<T>(content: T): T {
  if (!Array.isArray(content)) return content;
  let changed = false;
  const out = (content as unknown as any[]).map((part) => {
    if (!part || part.type !== 'image_url' || typeof part.image_url?.url !== 'string') return part;
    const check = checkImageDataUrl(normalizeImageUrl(part.image_url.url));
    if (!check.ok) {
      changed = true;
      return { type: 'text', text: invalidImageNote(check.head) };
    }
    if (check.url === part.image_url.url) return part;
    changed = true;
    return { ...part, image_url: { ...part.image_url, url: check.url } };
  });
  return (changed ? out : content) as unknown as T;
}
