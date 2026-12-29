"""App 图标 (立体陶土 M 版)。12-13 用户看了官网顶栏的陶土 M: 「看起来可以, APP 的图和 tab 的图标都换成这种」。

usage: python3 gen-clay-icons.py <clay-cutout.png> <out_dir>

clay-cutout = A6 出的陶土 m + 琥珀玻璃日, 已抠透明底 (docs/internal/rebrand/logo-src/mark-3d-clay.png)。
底板: 深石墨圆角方块 + 顶部一点柔光, 陶土 M 居中占 ~68%。

产出: tile-square-1024.png (不透明满幅, iOS / Android 背景用) / tile-1024.png (圆角透明) /
      icon-mac-1024.png (824 方块 + 投影) / icon-win-1024.png / icon.icns / icon.ico /
      favicon-{16,32,48,64,128,256,512}.png / favicon.ico / clay-mark-512.png (无底板, 透明)
"""
import os, sys, shutil, subprocess
from PIL import Image, ImageDraw, ImageFilter

SRC, OUT = sys.argv[1], sys.argv[2]
os.makedirs(OUT, exist_ok=True)
S = 1024


def rounded_mask(size, radius, ss=4):
    big = Image.new('L', (size * ss, size * ss), 0)
    ImageDraw.Draw(big).rounded_rectangle((0, 0, size * ss - 1, size * ss - 1), radius * ss, fill=255)
    return big.resize((size, size), Image.LANCZOS)


# 底板: 上 #2C2C30 → 下 #161618, 顶部中间一团柔光
bg = Image.new('RGB', (S, S))
px = bg.load()
for y in range(S):
    t = y / (S - 1)
    c = tuple(int(a + (b - a) * t) for a, b in zip((46, 46, 51), (20, 20, 22)))
    for x in range(S):
        px[x, y] = c
glow = Image.new('L', (S, S), 0)
ImageDraw.Draw(glow).ellipse((S * 0.18, -S * 0.25, S * 0.82, S * 0.45), fill=90)
glow = glow.filter(ImageFilter.GaussianBlur(120))
bg = Image.composite(Image.new('RGB', (S, S), (255, 244, 225)), bg, glow.point(lambda v: int(v * 0.35)))

bg.save(f'{OUT}/bg-1024.png')  # 纯底板 (Android 自适应图标的背景层)
clay = Image.open(SRC).convert('RGBA')
bbox = clay.split()[3].point(lambda v: 255 if v > 24 else 0).getbbox()
clay = clay.crop(bbox)
target = int(S * 0.68)
k = target / max(clay.size)
clay = clay.resize((int(clay.width * k), int(clay.height * k)), Image.LANCZOS)
ox, oy = (S - clay.width) // 2, (S - clay.height) // 2 + int(S * 0.02)
# 落在底板上的一点影子
sh = Image.new('L', (S, S), 0)
sh.paste(clay.split()[3], (ox, oy + 28))
sh = sh.filter(ImageFilter.GaussianBlur(26)).point(lambda v: int(v * 0.55))
tile_sq = bg.convert('RGBA')
tile_sq = Image.composite(Image.new('RGBA', (S, S), (0, 0, 0, 255)), tile_sq, sh)
tile_sq.alpha_composite(clay, (ox, oy))
tile_sq.convert('RGB').save(f'{OUT}/tile-square-1024.png')

tile = tile_sq.copy()
tile.putalpha(rounded_mask(S, 230))
tile.save(f'{OUT}/tile-1024.png')


def framed(side, shadow=True):
    c = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    t = tile.resize((side, side), Image.LANCZOS)
    off = (S - side) // 2
    if shadow:
        m = Image.new('L', (S, S), 0)
        m.paste(t.split()[3], (off, off + 12))
        s = Image.new('RGBA', (S, S), (0, 0, 0, 0))
        s.putalpha(m.point(lambda v: int(v * 0.32)))
        c = Image.alpha_composite(c, s.filter(ImageFilter.GaussianBlur(18)))
    c.alpha_composite(t, (off, off))
    return c


framed(824).save(f'{OUT}/icon-mac-1024.png')
framed(940, shadow=False).save(f'{OUT}/icon-win-1024.png')

iconset = f'{OUT}/icon.iconset'
shutil.rmtree(iconset, ignore_errors=True)
os.makedirs(iconset)
mac = Image.open(f'{OUT}/icon-mac-1024.png')
for s in [16, 32, 128, 256, 512]:
    mac.resize((s, s), Image.LANCZOS).save(f'{iconset}/icon_{s}x{s}.png')
    mac.resize((s * 2, s * 2), Image.LANCZOS).save(f'{iconset}/icon_{s}x{s}@2x.png')
subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', f'{OUT}/icon.icns'], check=True)
shutil.rmtree(iconset)

win = Image.open(f'{OUT}/icon-win-1024.png')
win.save(f'{OUT}/icon.ico', sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
# build/icon-win.png 和 renderer/assets/icon-win.png 要 256 (appIconPlatformGrid 测试钉着), 拷这张, 别拷 1024 的
win.resize((256, 256), Image.LANCZOS).save(f'{OUT}/icon-win-256.png')

# 浏览器标签页: 小尺寸用整块圆角底板 (浅色标签栏上陶土色会糊掉)
for s in [16, 32, 48, 64, 128, 256, 512]:
    tile.resize((s, s), Image.LANCZOS).save(f'{OUT}/favicon-{s}.png')
tile.save(f'{OUT}/favicon.ico', sizes=[(16, 16), (32, 32), (48, 48)])

mark = Image.new('RGBA', (512, 512), (0, 0, 0, 0))
cm = clay.copy()
k2 = 470 / max(cm.size)
cm = cm.resize((int(cm.width * k2), int(cm.height * k2)), Image.LANCZOS)
mark.alpha_composite(cm, ((512 - cm.width) // 2, (512 - cm.height) // 2))
mark.save(f'{OUT}/clay-mark-512.png')
print('ok')
