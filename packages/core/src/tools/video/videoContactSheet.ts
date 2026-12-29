/**
 * Video Contact Sheet Inspector — 把视频快速抽帧并拼成带时间戳水印的一张网格接触表 (Contact Sheet)
 *
 * 设计对齐 Codex 的两阶段粗到精视觉工作流 (Coarse-to-Fine Vision):
 *   1. 粗扫: 1 次 readfile(video.mp4) 抽出 4×4 (最多 16 帧) 带精确时间戳角标的关键帧,
 *      用 sharp 拼成一张 1920×1080 级接触表大图 + 元数据 (时长/分辨率/fps/音轨) —
 *      1 次往返 (~1.5K tokens) 看完整段视频, 而不是 20 轮 30K tokens 逐帧轰炸。
 *   2. 精看: 模型锁定具体区间后, 传 anchor="#t=12-18" (或 startSec/endSec) 对局部区间高密度抽帧。
 *
 * 零外部字体依赖: 时间戳徽章通过 sharp SVG composite 烧录到每格左上角,
 * 不依赖 ffmpeg 是否编译了 libfreetype / fontconfig, macOS/Windows/Linux 全平台可用。
 */

import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { ensureFfmpeg } from './renderVideoTool.js';

const execFileAsync = promisify(execFile);

// 注意: 绝不把 .ts (TypeScript 源码!) 当成 MPEG-TS 视频
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'webm', 'mkv', 'avi', 'm4v', 'flv']);

export function isVideoFile(filePath: string): boolean {
  const ext = path.extname(filePath).slice(1).toLowerCase();
  return VIDEO_EXTENSIONS.has(ext);
}

export interface VideoMetadata {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec?: string;
  audioCodec?: string;
  hasAudio: boolean;
}

export interface VideoAnchorRange {
  startSec?: number;
  endSec?: number;
  frames?: number;
}

export interface VideoContactSheetOptions {
  startSec?: number;
  endSec?: number;
  maxFrames?: number;
  columns?: number;
  cellWidth?: number;
}

export interface VideoContactSheetResult {
  base64: string;
  mediaType: 'image/jpeg';
  sheetWidth: number;
  sheetHeight: number;
  columns: number;
  rows: number;
  frameCount: number;
  timestamps: number[];
  windowStartSec: number;
  windowEndSec: number;
  metadata: VideoMetadata;
}

function parseTimeToken(raw: string): number | null {
  const s = raw.trim().replace(/s$/i, '');
  if (!s) return null;
  if (/^\d+(?:\.\d+)?$/.test(s)) return Number(s);
  const parts = s.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) return parts[0]! * 60 + parts[1]!;
  if (parts.length === 3) return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!;
  return null;
}

/**
 * 解析视频定位锚点:
 *   "#t=10-25" / "t=00:10-00:25" / "10-25" / "#t=12.5" / "#t=10-25&frames=12"
 */
export function parseVideoAnchor(raw: string | undefined): VideoAnchorRange | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^#/, '');
  if (!cleaned) return null;

  let startSec: number | undefined;
  let endSec: number | undefined;
  let frames: number | undefined;

  const framesMatch = cleaned.match(/(?:^|[&,;\s])frames=(\d+)/i);
  if (framesMatch) {
    const n = Number(framesMatch[1]);
    if (Number.isFinite(n) && n >= 1) frames = Math.min(25, Math.max(1, Math.floor(n)));
  }

  const rangeMatch = cleaned.match(/(?:^|[&,;\s])(?:t=)?([\d:.]+s?)\s*[-–~]\s*([\d:.]+s?)(?:$|[&,;\s])/i);
  if (rangeMatch) {
    const a = parseTimeToken(rangeMatch[1]!);
    const b = parseTimeToken(rangeMatch[2]!);
    if (a !== null && b !== null) {
      startSec = Math.min(a, b);
      endSec = Math.max(a, b);
    }
  } else {
    const singleMatch = cleaned.match(/(?:^|[&,;\s])t=([\d:.]+s?)(?:$|[&,;\s])/i);
    if (singleMatch) {
      const t = parseTimeToken(singleMatch[1]!);
      if (t !== null) {
        startSec = Math.max(0, t - 1);
        endSec = t + 1;
      }
    }
  }

  if (startSec === undefined && endSec === undefined && frames === undefined) return null;
  return { startSec, endSec, frames };
}

export function formatTimestamp(sec: number): string {
  const safe = Math.max(0, sec);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  const whole = Math.floor(rem);
  const tenths = Math.floor((rem - whole) * 10);
  return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${tenths}`;
}

function parseFraction(raw: string | undefined): number {
  if (!raw) return 0;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    return b > 0 && Number.isFinite(a) ? a / b : 0;
  }
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

/** 用 ffprobe (优先) 或 ffmpeg stderr 探测视频元数据 */
export async function probeVideoMetadata(filePath: string, ffmpegBin: string): Promise<VideoMetadata> {
  const ffprobeBin = ffmpegBin === 'ffmpeg'
    ? 'ffprobe'
    : path.join(path.dirname(ffmpegBin), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');

  try {
    const { stdout } = await execFileAsync(ffprobeBin, [
      '-v', 'error',
      '-print_format', 'json',
      '-show_format',
      '-show_streams',
      filePath,
    ], { timeout: 15_000, maxBuffer: 4 * 1024 * 1024 });
    const parsed = JSON.parse(stdout) as {
      format?: { duration?: string };
      streams?: Array<{
        codec_type?: string;
        codec_name?: string;
        width?: number;
        height?: number;
        r_frame_rate?: string;
        avg_frame_rate?: string;
        duration?: string;
      }>;
    };
    const streams = Array.isArray(parsed.streams) ? parsed.streams : [];
    const v = streams.find((s) => s.codec_type === 'video');
    const a = streams.find((s) => s.codec_type === 'audio');
    const durationSec = Number(parsed.format?.duration ?? v?.duration ?? 0) || 0;
    const fps = parseFraction(v?.avg_frame_rate) || parseFraction(v?.r_frame_rate) || 0;
    return {
      durationSec,
      width: Number(v?.width ?? 0) || 0,
      height: Number(v?.height ?? 0) || 0,
      fps: Math.round(fps * 100) / 100,
      videoCodec: v?.codec_name,
      audioCodec: a?.codec_name,
      hasAudio: Boolean(a),
    };
  } catch {
    // fallback: parse `ffmpeg -i <file>` stderr
    try {
      await execFileAsync(ffmpegBin, ['-i', filePath], { timeout: 15_000 });
    } catch (err: any) {
      const stderr = String(err?.stderr ?? '');
      const durM = stderr.match(/Duration:\s*(\d+):(\d+):([\d.]+)/);
      const durationSec = durM
        ? Number(durM[1]) * 3600 + Number(durM[2]) * 60 + Number(durM[3])
        : 0;
      const resM = stderr.match(/Video:.*?,\s*(\d{2,5})x(\d{2,5})/);
      const fpsM = stderr.match(/([\d.]+)\s*fps/);
      return {
        durationSec,
        width: resM ? Number(resM[1]) : 0,
        height: resM ? Number(resM[2]) : 0,
        fps: fpsM ? Number(fpsM[1]) : 0,
        hasAudio: /Audio:/i.test(stderr),
      };
    }
    return { durationSec: 0, width: 0, height: 0, fps: 0, hasAudio: false };
  }
}

/** 计算均匀覆盖区间的采样时间戳列表 */
export function computeSampleTimestamps(
  startSec: number,
  endSec: number,
  maxFrames: number,
): number[] {
  const span = Math.max(0, endSec - startSec);
  const capped = Math.min(25, Math.max(1, Math.floor(maxFrames)));
  if (span <= 0.05 || capped === 1) return [Number(startSec.toFixed(2))];
  // 短片段不抽重复帧: 最多约 4 fps 密度
  const sensibleCount = Math.max(2, Math.min(capped, Math.ceil(span * 4) + 1));
  const count = Math.min(capped, sensibleCount);
  const out: number[] = [];
  // 留足尾部余量 (避免低帧率视频最后 1 帧精确落到 EOF 之后导致 ffmpeg 无帧可吐)
  const tailMargin = Math.min(0.25, span / (count + 1));
  const usableSpan = Math.max(0, span - tailMargin);
  for (let i = 0; i < count; i++) {
    const ratio = count === 1 ? 0 : i / (count - 1);
    const raw = startSec + ratio * usableSpan;
    out.push(Number(raw.toFixed(2)));
  }
  return out;
}

function makeTimestampBadgeSvg(index: number, ts: string): Buffer {
  const text = `#${index} ${ts}`;
  const w = Math.max(82, text.length * 9 + 18);
  const h = 24;
  const svg = `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">`
    + `<rect x="0" y="0" width="${w}" height="${h}" rx="5" fill="rgba(10,12,16,0.78)" stroke="rgba(255,255,255,0.22)" stroke-width="1"/>`
    + `<text x="9" y="16" font-family="ui-monospace,SFMono-Regular,Menlo,Consolas,monospace" font-size="13" font-weight="600" fill="#ffffff">${text}</text>`
    + `</svg>`;
  return Buffer.from(svg, 'utf8');
}

/**
 * 抽取视频关键帧并拼成单张带时间戳水印的 Contact Sheet JPEG。
 */
export async function readVideoContactSheet(
  filePath: string,
  options: VideoContactSheetOptions = {},
): Promise<VideoContactSheetResult> {
  const ffmpeg = await ensureFfmpeg();
  if (!ffmpeg) {
    throw new Error('FFmpeg not found. Install ffmpeg on PATH or download FFmpeg in Settings → Storage.');
  }

  const metadata = await probeVideoMetadata(filePath, ffmpeg);
  const duration = metadata.durationSec > 0 ? metadata.durationSec : 10;
  const windowStartSec = Math.max(0, Math.min(options.startSec ?? 0, Math.max(0, duration - 0.1)));
  const windowEndSec = Math.max(
    windowStartSec,
    Math.min(options.endSec ?? duration, duration),
  );

  const requestedFrames = options.maxFrames ?? (duration <= 3 ? 6 : duration <= 12 ? 9 : 16);
  const timestamps = computeSampleTimestamps(windowStartSec, windowEndSec, requestedFrames);

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'neox-vcs-'));
  try {
    const framePaths: Array<{ idx: number; ts: number; file: string }> = [];
    const CONCURRENCY = 4;
    let cursor = 0;

    const extractOne = async () => {
      while (cursor < timestamps.length) {
        const idx = cursor++;
        const ts = timestamps[idx]!;
        const outPath = path.join(tmpDir, `f-${String(idx).padStart(3, '0')}.jpg`);
        try {
          await execFileAsync(ffmpeg, [
            '-hide_banner',
            '-loglevel', 'error',
            '-ss', String(ts),
            '-i', filePath,
            '-frames:v', '1',
            '-q:v', '3',
            '-y',
            outPath,
          ], { timeout: 20_000 });
          const st = await fs.stat(outPath).catch(() => null);
          if (st && st.size > 0) {
            framePaths.push({ idx, ts, file: outPath });
          }
        } catch {
          // 单帧越界/损坏跳过，其余帧照常拼版
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, timestamps.length) }, extractOne));
    framePaths.sort((a, b) => a.idx - b.idx);

    if (framePaths.length === 0) {
      throw new Error('Could not extract any decodable video frames.');
    }

    const sharp = (await import('sharp')).default;
    const firstMeta = await sharp(framePaths[0]!.file).metadata();
    const srcW = firstMeta.width || metadata.width || 1280;
    const srcH = firstMeta.height || metadata.height || 720;
    const aspect = srcH > 0 ? srcW / srcH : 16 / 9;

    const count = framePaths.length;
    const columns = options.columns
      ? Math.max(1, Math.min(5, Math.floor(options.columns)))
      : (count <= 2 ? count : count <= 4 ? 2 : count <= 9 ? 3 : 4);
    const rows = Math.ceil(count / columns);

    // 单格宽度自适应: 保证总宽 ~1600-1920px, 每格文字与细节清晰
    const cellW = Math.max(240, Math.min(640, options.cellWidth ?? Math.floor(1920 / columns)));
    const cellH = Math.max(160, Math.min(640, Math.round(cellW / Math.max(0.4, Math.min(2.6, aspect)))));
    const gap = 4;
    const sheetW = columns * cellW + (columns + 1) * gap;
    const sheetH = rows * cellH + (rows + 1) * gap;

    const composites: Array<{ input: Buffer; left: number; top: number }> = [];
    for (let i = 0; i < framePaths.length; i++) {
      const item = framePaths[i]!;
      const col = i % columns;
      const row = Math.floor(i / columns);
      const left = gap + col * (cellW + gap);
      const top = gap + row * (cellH + gap);

      const badge = makeTimestampBadgeSvg(i + 1, formatTimestamp(item.ts));
      const cellBuf = await sharp(item.file)
        .resize(cellW, cellH, { fit: 'contain', background: { r: 12, g: 14, b: 18, alpha: 1 } })
        .composite([{ input: badge, left: 8, top: 8 }])
        .jpeg({ quality: 86 })
        .toBuffer();

      composites.push({ input: cellBuf, left, top });
    }

    const sheetBuf = await sharp({
      create: {
        width: sheetW,
        height: sheetH,
        channels: 3,
        background: { r: 18, g: 20, b: 26 },
      },
    })
      .composite(composites)
      .jpeg({ quality: 84 })
      .toBuffer();

    return {
      base64: sheetBuf.toString('base64'),
      mediaType: 'image/jpeg',
      sheetWidth: sheetW,
      sheetHeight: sheetH,
      columns,
      rows,
      frameCount: framePaths.length,
      timestamps: framePaths.map((f) => f.ts),
      windowStartSec,
      windowEndSec,
      metadata: {
        ...metadata,
        width: metadata.width || srcW,
        height: metadata.height || srcH,
      },
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export function formatVideoSheetSummary(fileName: string, sheet: VideoContactSheetResult): string {
  const m = sheet.metadata;
  const dims = m.width && m.height ? `${m.width}×${m.height}` : 'unknown';
  const fpsStr = m.fps > 0 ? `${m.fps}fps` : 'unknown fps';
  const durStr = m.durationSec > 0 ? `${m.durationSec.toFixed(1)}s` : 'unknown';
  const audioStr = m.hasAudio ? `audio:${m.audioCodec || 'yes'}` : 'no audio';
  const tsList = sheet.timestamps.map((t, i) => `#${i + 1}=${formatTimestamp(t)}`).join(', ');
  return [
    `[Video Contact Sheet] ${fileName} (${dims}, ${fpsStr}, duration ${durStr}, ${audioStr})`,
    `Grid: ${sheet.columns}×${sheet.rows} (${sheet.frameCount} frames covering ${formatTimestamp(sheet.windowStartSec)}–${formatTimestamp(sheet.windowEndSec)}, sheet ${sheet.sheetWidth}×${sheet.sheetHeight})`,
    `Frames: ${tsList}`,
    `Tip: To inspect a specific moment in higher temporal detail, call readfile(path, anchor="#t=START-END") (e.g. anchor="#t=10-16"). To zoom into a region of an image, pass crop={x,y,width,height} with detail="original".`,
  ].join('\n');
}
