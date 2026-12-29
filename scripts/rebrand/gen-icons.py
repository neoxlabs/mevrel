"""Mevrel 图标全套。

usage: python3 gen-icons.py <master.png> <out_dir>

master = A6 gpt-image 出的整张方块图 (m 两座山 + 金色日出, 方案 7 细化版 r3), 四角是黑底。
源图在 docs/internal/rebrand/logo-src/master-r3.png。换图标只要换 master 重跑。

产出 (out_dir):
  tile-1024.png        纯方块 (圆角透明), 铺满 1024
  icon-mac-1024.png    mac 规范: 824 方块居中 + 淡投影 (跟原 build/icon.png 同一套边距)
  icon-win-1024.png    Windows: 方块占 940, 边距小一点 (任务栏小尺寸更清楚)
  icon.icns / icon.ico
  glyph-white.png      白 m + 金太阳, 透明底 (深色底上用)
  glyph-color.png      紫 m + 金太阳, 透明底 (浅色底上用)
  glyph-black.png      纯黑剪影 (菜单栏模板图的源)
  tray-18.png / tray-36.png   菜单栏模板图
"""
import os, subprocess, sys, shutil
from PIL import Image, ImageDraw, ImageFilter

SRC, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
VIOLET = (84, 52, 240)
SS = 4  # 圆角超采样


def rounded_mask(size, radius):
    big = Image.new('L', (size * SS, size * SS), 0)
    ImageDraw.Draw(big).rounded_rectangle((0, 0, size * SS - 1, size * SS - 1), radius * SS, fill=255)
    return big.resize((size, size), Image.LANCZOS)


src = Image.open(SRC).convert('RGB')
# 方块范围: 亮度明显高于四角黑底的区域
gray = src.convert('L').point(lambda v: 255 if v > 40 else 0)
bbox = gray.getbbox()
tile_src = src.crop(bbox)
side = min(tile_src.size)
tile_src = tile_src.crop(((tile_src.width - side) // 2, (tile_src.height - side) // 2,
                          (tile_src.width - side) // 2 + side, (tile_src.height - side) // 2 + side))
# 往里收一圈, 去掉原图圆角边缘的黑色过渡
inset = int(side * 0.012)
tile_src = tile_src.crop((inset, inset, side - inset, side - inset)).resize((1024, 1024), Image.LANCZOS)

tile_src.save(f'{OUT}/tile-square-1024.png')  # 不带圆角、不透明 —— iOS AppIcon / Android 自适应背景用
tile = tile_src.convert('RGBA')
tile.putalpha(rounded_mask(1024, 230))
tile.save(f'{OUT}/tile-1024.png')


def framed(tile_side, shadow=True):
    c = Image.new('RGBA', (1024, 1024), (0, 0, 0, 0))
    t = tile.resize((tile_side, tile_side), Image.LANCZOS)
    off = (1024 - tile_side) // 2
    if shadow:
        sh = Image.new('RGBA', (1024, 1024), (0, 0, 0, 0))
        m = Image.new('L', (1024, 1024), 0)
        m.paste(t.split()[3], (off, off + 12))
        sh.putalpha(m.point(lambda v: int(v * 0.32)))
        c = Image.alpha_composite(c, sh.filter(ImageFilter.GaussianBlur(18)))
    c.alpha_composite(t, (off, off))
    return c


framed(824).save(f'{OUT}/icon-mac-1024.png')
framed(940, shadow=False).save(f'{OUT}/icon-win-1024.png')

# icns
iconset = f'{OUT}/icon.iconset'
shutil.rmtree(iconset, ignore_errors=True)
os.makedirs(iconset)
mac = Image.open(f'{OUT}/icon-mac-1024.png')
for s in [16, 32, 128, 256, 512]:
    mac.resize((s, s), Image.LANCZOS).save(f'{iconset}/icon_{s}x{s}.png')
    mac.resize((s * 2, s * 2), Image.LANCZOS).save(f'{iconset}/icon_{s}x{s}@2x.png')
subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', f'{OUT}/icon.icns'], check=True)
shutil.rmtree(iconset)

# ico (16 → 256)
win = Image.open(f'{OUT}/icon-win-1024.png')
win.save(f'{OUT}/icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])

# 图形抠出来: 白色笔画 = m, 偏黄 = 太阳
px = tile_src.load()
W = H = 1024
m_mask = Image.new('L', (W, H), 0)
s_mask = Image.new('L', (W, H), 0)
mp, sp = m_mask.load(), s_mask.load()
for y in range(H):
    for x in range(W):
        r, g, b = px[x, y]
        if min(r, g, b) > 150 and max(r, g, b) - min(r, g, b) < 60:
            mp[x, y] = min(255, int((min(r, g, b) - 150) * 2.6))
        elif r > 170 and g > 100 and b < 110 and r - b > 90:
            sp[x, y] = 255
m_mask = m_mask.filter(ImageFilter.GaussianBlur(0.6))
s_mask = s_mask.filter(ImageFilter.GaussianBlur(0.6))
gb = Image.merge('L', [m_mask]).point(lambda v: v)
union = Image.new('L', (W, H), 0)
union.paste(255, (0, 0), m_mask)
union.paste(255, (0, 0), s_mask)
box = union.getbbox()
pad = int((box[2] - box[0]) * 0.06)
box = (max(0, box[0] - pad), max(0, box[1] - pad), min(W, box[2] + pad), min(H, box[3] + pad))


def glyph(mcol, scol):
    g = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    g.paste(Image.new('RGBA', (W, H), mcol + (255,)), (0, 0), m_mask)
    g.paste(Image.new('RGBA', (W, H), scol + (255,)), (0, 0), s_mask)
    g = g.crop(box)
    s = max(g.size)
    sq = Image.new('RGBA', (s, s), (0, 0, 0, 0))
    sq.alpha_composite(g, ((s - g.width) // 2, (s - g.height) // 2))
    return sq.resize((512, 512), Image.LANCZOS)


SUN = (255, 176, 32)
glyph((255, 255, 255), SUN).save(f'{OUT}/glyph-white.png')
glyph(VIOLET, SUN).save(f'{OUT}/glyph-color.png')
black = glyph((0, 0, 0), (0, 0, 0))
black.save(f'{OUT}/glyph-black.png')
black.resize((18, 18), Image.LANCZOS).save(f'{OUT}/tray-18.png')
black.resize((36, 36), Image.LANCZOS).save(f'{OUT}/tray-36.png')

# 桌面渲染层的品牌标 (文件名沿用旧的, 引用处不用改): 浅色主题紫 m、深色主题白 m, 太阳都是金色
B = f'{OUT}/renderer-brand'
os.makedirs(B, exist_ok=True)
color = Image.open(f'{OUT}/glyph-color.png'); white = Image.open(f'{OUT}/glyph-white.png')
for name, img, s in [('mark-ring.webp', color, 256), ('mark-ring-96.webp', color, 96), ('mark-ring-dark.webp', white, 256),
                     ('motion-ring.webp', color, 192), ('mark-color-96.webp', color, 96)]:
    img.resize((s, s), Image.LANCZOS).save(f'{B}/{name}', quality=94)
for name, img in [('mark-color.png', color), ('mark-white.png', white), ('mark-black.png', black)]:
    img.save(f'{B}/{name}')
on_black = Image.new('RGBA', (512, 512), (0, 0, 0, 255)); on_black.alpha_composite(white); on_black.save(f'{B}/mark-color-on-black.png')
for name, s in [('mark-ring-mask.png', 128), ('motion-ring-mask.png', 192)]:
    a = color.split()[3].resize((s, s), Image.LANCZOS)
    m = Image.new('RGBA', (s, s), (255, 255, 255, 0)); m.putalpha(a); m.save(f'{B}/{name}')
tile.resize((1024, 1024)).save(f'{B}/app-icon-color.png')
# logo-mark.svg (单色, currentColor 走遮罩) / logo-mark-color.svg (彩色): 结构跟旧文件一样, 只换内嵌图
import base64, io
def b64(img, s):
    bio = io.BytesIO(); img.resize((s, s), Image.LANCZOS).save(bio, 'PNG'); return base64.b64encode(bio.getvalue()).decode()
mask_png = Image.new('RGBA', (256, 256), (255, 255, 255, 0)); mask_png.putalpha(color.split()[3].resize((256, 256), Image.LANCZOS))
open(f'{B}/logo-mark.svg', 'w').write(
    '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 128 128" role="img" aria-label="Mevrel">\n'
    f'  <defs>\n    <mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128">\n      <image width="128" height="128" xlink:href="data:image/png;base64,{b64(mask_png, 256)}"/>\n    </mask>\n  </defs>\n'
    '  <rect width="128" height="128" fill="currentColor" mask="url(#m)"/>\n</svg>\n')
open(f'{B}/logo-mark-color.svg', 'w').write(
    '<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 128 128" width="1024" height="1024" role="img" aria-label="Mevrel">\n'
    f'  <image width="128" height="128" xlink:href="data:image/png;base64,{b64(color, 256)}"/>\n</svg>\n')
print('ok')
