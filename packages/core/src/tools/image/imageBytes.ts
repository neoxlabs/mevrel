
import { execFile } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import * as zlib from 'zlib';

const execFileAsync = promisify(execFile);

/* PNG 必须比满 8 字节: adb shell (非 exec-out) 会把 \n 改成 \r\n, 前 4 字节照样是 89 50 4E 47 */
const SAFE_SIGNATURES: ReadonlyArray<readonly number[]> = [
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], // PNG
  [0xff, 0xd8, 0xff], // JPEG
  [0x47, 0x49, 0x46, 0x38], // GIF8
];
const SALVAGE_SCAN_BYTES = 4096;

function safeSignatureAt(buf: Buffer, i: number): boolean {
  for (const sig of SAFE_SIGNATURES) {
    if (i + sig.length <= buf.length && sig.every((b, k) => buf[i + k] === b)) return true;
  }
  return i + 12 <= buf.length
    && buf.toString('latin1', i, i + 4) === 'RIFF' && buf.toString('latin1', i + 8, i + 12) === 'WEBP';
}

/** 认得、但上游不收的图片格式 —— 需要转码 */
export type ForeignImageFormat = 'BMP' | 'TIFF' | 'HEIC' | 'AVIF' | 'ICO';

export function detectForeignImageFormat(buf: Buffer): ForeignImageFormat | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x42 && buf[1] === 0x4d) return 'BMP';
  if ((buf[0] === 0x49 && buf[1] === 0x49 && buf[2] === 0x2a && buf[3] === 0)
    || (buf[0] === 0x4d && buf[1] === 0x4d && buf[2] === 0 && buf[3] === 0x2a)) return 'TIFF';
  if (buf.toString('latin1', 4, 8) === 'ftyp') {
    const brand = buf.toString('latin1', 8, 12);
    if (/^avi[fs]$/.test(brand)) return 'AVIF';
    if (/^(heic|heix|hevc|hevx|heim|heis|mif1|msf1)$/.test(brand)) return 'HEIC';
  }
  if (buf[0] === 0 && buf[1] === 0 && buf[2] === 1 && buf[3] === 0) return 'ICO';
  return null;
}

export interface PreparedImage {
  buffer: Buffer;
  /** 原文件是别的格式, 已转成 PNG */
  convertedFrom?: ForeignImageFormat;
  /** 切掉了开头多少字节的噪声 */
  strippedPrefixBytes?: number;
}

export class InvalidImageError extends Error {}

function printableHead(buf: Buffer, n = 32): string {
  return buf.subarray(0, n).toString('latin1').replace(/[^\x20-\x7e]/g, '.');
}

export async function prepareImageBuffer(buffer: Buffer, filePath = ''): Promise<PreparedImage> {
  const name = filePath ? path.basename(filePath) : '这个文件';
  if (buffer.length === 0) throw new InvalidImageError(`${name} 是空文件 (0 字节), 生成它的命令没有输出图片`);
  if (safeSignatureAt(buffer, 0)) return { buffer };

  const limit = Math.min(buffer.length, SALVAGE_SCAN_BYTES);
  for (let i = 1; i < limit; i++) {
    if (safeSignatureAt(buffer, i)) return { buffer: buffer.subarray(i), strippedPrefixBytes: i };
  }

  /* 89 'PNG' 后面是 \r\r\n 或 \r\n\x1a\r\n: 换行被改写过, 字节已经坏了, 救不回来 */
  if (buffer.length > 8 && buffer.toString('latin1', 1, 4) === 'PNG' && buffer.indexOf('\r\r\n', 4, 'latin1') !== -1) {
    throw new InvalidImageError(
      `${name} 的 PNG 字节被改坏了 (换行 \\n 被替换成 \\r\\n)。adb 截图请用 \`adb exec-out screencap -p > x.png\`, `
      + '或在设备上 `screencap -p /sdcard/x.png` 后 `adb pull` —— 不要用 `adb shell screencap -p`',
    );
  }

  const foreign = detectForeignImageFormat(buffer);
  if (foreign) {
    const png = await transcodeToPng(buffer, foreign);
    if (png) return { buffer: png, convertedFrom: foreign };
    throw new InvalidImageError(`${name} 是 ${foreign} 图片, 本机没法转成 PNG; 请先用别的工具转成 PNG / JPEG 再读`);
  }

  const head = printableHead(buffer);
  const looksText = /^[\x09\x0a\x0d\x20-\x7e]{16,}/.test(buffer.subarray(0, 64).toString('latin1'));
  throw new InvalidImageError(
    looksText
      ? `${name} 的内容是文字, 不是图片 (开头: "${head}")。多半是生成它的命令报错了, 错误信息被写进了这个文件`
      : `${name} 不是 PNG / JPEG / GIF / WEBP / BMP / TIFF / HEIC 图片 (开头: "${head}")`,
  );
}

/* ---------------- 转码 ---------------- */

async function transcodeToPng(buffer: Buffer, fmt: ForeignImageFormat): Promise<Buffer | null> {
  try {
    const sharp = (await import('sharp')).default;
    return await sharp(buffer).png().toBuffer();
  } catch { /* sharp 没装, 或 prebuilt 不支持该格式 (BMP / ICO / HEVC 的 HEIC) */ }
  if (fmt === 'BMP') {
    const png = decodeBmpToPng(buffer);
    if (png) return png;
  }
  if (process.platform === 'darwin') return sipsToPng(buffer);
  return null;
}

async function sipsToPng(buffer: Buffer): Promise<Buffer | null> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'neox-img-'));
  try {
    const src = path.join(dir, 'in');
    const out = path.join(dir, 'out.png');
    await fs.writeFile(src, buffer);
    await execFileAsync('sips', ['-s', 'format', 'png', src, '--out', out], { timeout: 20_000 });
    return await fs.readFile(out);
  } catch {
    return null;
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** 未压缩 BMP (24 / 32 位, BI_RGB / BI_BITFIELDS) → PNG。Windows 截图存盘基本都是这种。 */
export function decodeBmpToPng(buf: Buffer): Buffer | null {
  if (buf.length < 54 || buf[0] !== 0x42 || buf[1] !== 0x4d) return null;
  const dataOffset = buf.readUInt32LE(10);
  const width = buf.readInt32LE(18);
  const rawHeight = buf.readInt32LE(22);
  const bpp = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);
  const height = Math.abs(rawHeight);
  if (width <= 0 || height === 0 || width * height > 100_000_000) return null;
  if (!(bpp === 24 || bpp === 32) || !(compression === 0 || (compression === 3 && bpp === 32))) return null;
  const bytesPerPx = bpp / 8;
  const stride = Math.ceil((width * bytesPerPx) / 4) * 4;
  if (dataOffset + stride * height > buf.length) return null;

  const rgba = Buffer.alloc(width * height * 4);
  let anyAlpha = false;
  for (let y = 0; y < height; y++) {
    const srcRow = dataOffset + (rawHeight > 0 ? height - 1 - y : y) * stride;
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * bytesPerPx;
      const d = (y * width + x) * 4;
      rgba[d] = buf[s + 2];
      rgba[d + 1] = buf[s + 1];
      rgba[d + 2] = buf[s];
      rgba[d + 3] = bpp === 32 ? buf[s + 3] : 255;
      if (bpp === 32 && buf[s + 3] !== 0) anyAlpha = true;
    }
  }
  /* 32 位 BMP 的 alpha 通道常年全 0 (没用), 按不透明处理, 否则整张图是透明的 */
  if (bpp === 32 && !anyAlpha) for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
  return encodePngRgba(width, height, rgba);
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function encodePngRgba(width: number, height: number, rgba: Buffer): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}
