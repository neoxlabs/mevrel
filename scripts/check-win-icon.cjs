/*
 * Windows 打包前查一遍图标 —— 只查不改。
 *
 * Mevrel 图标由 scripts/rebrand/render-mevrel.cjs 在 macOS 一次生成，产物直接进仓。
 *
 * 查:
 *   1. build/icon.ico 跟 renderer/assets/icon.ico 逐字节一致 (安装器 / exe 用前者, 窗口和托盘用后者)
 *   2. 256 帧必须是 PNG (Win10 Explorer 拒收 BMP-256, 整份 ICO 解析失败会掉回 Electron 原子标)
 *   3. 新标平均色度约 145.5，排除近灰的漩涡标和旧陶土标。
 *   4. build/ 和 renderer/assets 的 icon-win.png 都是 256 宽 (appIconPlatformGrid 测试也钉着)
 *
 */
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');

const ROOT = path.resolve(__dirname, '..');
const BUILD_ICO = path.join(ROOT, 'build/icon.ico');
const RENDERER_ICO = path.join(ROOT, 'apps/desktop/src/ui/renderer/assets/icon.ico');
const WIN_PNGS = [
  path.join(ROOT, 'build/icon-win.png'),
  path.join(ROOT, 'apps/desktop/src/ui/renderer/assets/icon-win.png'),
];
const MIN_CHROMA = 50;

function fail(msg) {
  console.error(`❌ Win 图标: ${msg}\n   在 macOS 运行 node scripts/rebrand/render-mevrel.cjs <输出目录>，同步生成的 build 和 apps 目录`);
  process.exit(1);
}

function frame256(buf) {
  const count = buf.readUInt16LE(4);
  for (let i = 0; i < count; i++) {
    const o = 6 + i * 16;
    if ((buf[o] || 256) !== 256) continue;
    const size = buf.readUInt32LE(o + 8);
    const off = buf.readUInt32LE(o + 12);
    return buf.subarray(off, off + size);
  }
  return null;
}

async function meanChroma(png) {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const ch = info.channels;
  let sum = 0, n = 0;
  for (let i = 0; i < data.length; i += ch) {
    if (data[i + 3] < 128) continue;
    sum += Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]);
    n++;
  }
  return n ? sum / n : 0;
}

(async () => {
  for (const f of [BUILD_ICO, RENDERER_ICO, ...WIN_PNGS]) {
    if (!fs.existsSync(f)) fail(`缺 ${path.relative(ROOT, f)}`);
  }
  const ico = fs.readFileSync(BUILD_ICO);
  if (!ico.equals(fs.readFileSync(RENDERER_ICO))) {
    fail('build/icon.ico 和 renderer/assets/icon.ico 不一致 (安装器和窗口会是两个图标)');
  }
  const png = frame256(ico);
  if (!png) fail('icon.ico 缺 256 帧');
  if (!(png[0] === 0x89 && png[1] === 0x50 && png[2] === 0x4e && png[3] === 0x47)) {
    fail('icon.ico 的 256 帧不是 PNG (Win10 Explorer 会整份拒收)');
  }
  const chroma = await meanChroma(png);
  if (chroma < MIN_CHROMA) fail(`icon.ico 平均色度 ${chroma.toFixed(1)}，请检查是否误用了旧标`);
  for (const f of WIN_PNGS) {
    const { width } = await sharp(f).metadata();
    if (width !== 256) fail(`${path.relative(ROOT, f)} 是 ${width} 宽, 要 256`);
  }
  console.log(`✓ Win 图标: ico 两份一致 / 256 帧 PNG / 色度 ${chroma.toFixed(1)} / icon-win.png 256`);
})().catch((e) => fail(e.message));
