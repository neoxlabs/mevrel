"""Mevrel 字标生成。

usage: python3 gen-wordmarks.py <out_dir> <原 brand 目录 (取 lockup 左侧 mark)>

字体是 OFL, 从 github.com/google/fonts 下载到 FONT_DIR:
  ofl/outfit/Outfit[wght].ttf -> Outfitwght.ttf
12-12 第二版: 全小写 + 同一字体做后缀; 第一版 (Michroma 大写 + 末字母渐变) 用户说「最后的 E 看不清」, 弃用。
最终字体等图标定了再换 (候选见 docs/internal/rebrand/wordmark-candidates-r2.png)。
"""
import sys, os
from PIL import Image, ImageDraw, ImageFont

FONT_DIR = os.environ.get('MT_FONT_DIR', '/tmp/mt-fonts/')
FONT, WEIGHT = 'Outfitwght.ttf', 600
NAME = os.environ.get('MT_NAME', 'Mevrel')  # M 大写, 跟后缀 Code / Work 首字母大写协调
OUT = sys.argv[1]
BRAND = sys.argv[2] if len(sys.argv) > 2 else None
os.makedirs(OUT, exist_ok=True)

WHITE = (244, 244, 246); NAVY = (14, 21, 47); BLACK = (0, 0, 0)
PURPLE = (124, 77, 255); BLUE = (70, 112, 240); ORANGE = (240, 100, 32); GREEN = (46, 170, 110); ORCH = (100, 52, 240)


def font(size):
    f = ImageFont.truetype(FONT_DIR + FONT, size)
    axes = f.get_variation_axes()
    f.set_variation_by_axes([WEIGHT if b'eight' in a.get('name', b'') else a['default'] for a in axes])
    return f


def grad(size, stops):
    w, h = size
    im = Image.new('RGB', size)
    px = im.load()
    n = len(stops) - 1
    for y in range(h):
        t = y / max(1, h - 1) * n
        k = min(int(t), n - 1)
        fr = t - k
        c = tuple(int(stops[k][j] + (stops[k + 1][j] - stops[k][j]) * fr) for j in range(3))
        for x in range(w):
            px[x, y] = c
    return im


def render(H, base, suffix=None, sufcolor=None, pad=0.06):
    # 字号: 让 x 高 ≈ 0.42H, 上伸部 (t) 不出画布
    probe = font(100)
    xh = probe.getbbox('x')
    size = int(100 * H * 0.42 / (xh[3] - xh[1]))
    f = font(size)
    d = ImageDraw.Draw(Image.new('L', (1, 1)))
    gap = int(size * 0.26)
    wN = d.textlength(NAME, font=f)
    wS = d.textlength(suffix, font=f) if suffix else 0
    x0 = int(H * pad)
    W = int(x0 * 2 + wN + (gap + wS if suffix else 0))
    # 基线: 让 x 高居中略偏下 (上伸部占上方空间)
    xb = f.getbbox('x')
    y = int((H - (xb[3] - xb[1])) / 2 - xb[1] + H * 0.06)
    img = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    m = Image.new('L', (W, H), 0)
    ImageDraw.Draw(m).text((x0, y), NAME, font=f, fill=255)
    fill = base.resize((W, H)) if isinstance(base, Image.Image) else Image.new('RGB', (W, H), base)
    img.paste(fill, (0, 0), m)
    if suffix:
        m2 = Image.new('L', (W, H), 0)
        ImageDraw.Draw(m2).text((x0 + wN + gap, y), suffix, font=f, fill=255)
        img.paste(Image.new('RGB', (W, H), sufcolor), (0, 0), m2)
    return img


def save(img, name, webp60=False):
    img.save(f'{OUT}/{name}.png')
    if webp60:
        r = img.resize((int(img.width * 60 / img.height), 60), Image.LANCZOS)
        r.save(f'{OUT}/{name}-60.webp', quality=92)


for suf, col in [('Code', PURPLE), ('Work', BLUE), ('Life', GREEN)]:
    save(render(279, WHITE, suf, col), f'{suf.lower()}-white', True)
    save(render(279, NAVY, suf, col), f'{suf.lower()}-black')
    save(render(300, NAVY, suf, col), f'{suf.lower()}-coord', True)
save(render(300, WHITE, 'Pilot', ORANGE), 'pilot-white', True)
save(render(300, NAVY, 'Pilot', ORANGE), 'pilot-coord', True)
save(render(260, WHITE), 'plain-white')
save(render(130, BLACK), 'mask-black')
save(render(130, WHITE), 'brand-dark')
save(render(242, NAVY), 'theme-chenguang')
save(render(244, grad((10, 244), [(250, 250, 252), (200, 204, 212), (128, 136, 148), (226, 228, 236)])), 'theme-moye')
save(render(325, grad((10, 325), [(250, 176, 30), (232, 120, 10), (196, 62, 0)])), 'theme-nuanyang')
save(render(60, NAVY, 'Orch', ORCH, pad=0.03), 'orch-light')
save(render(60, WHITE, 'Orch', ORCH, pad=0.03), 'orch-dark')


# 12-13 新图标定了: lockup 左边的图形用 gen-icons.py 出的 glyph (MT_GLYPH_DIR), 不再从旧图里裁陶土圆环
GLYPH_DIR = os.environ.get('MT_GLYPH_DIR')


def glyph_for(variant, size):
    """variant: color (浅底) / white (深底) / mono-black / mono-white"""
    if variant in ('color', 'white'):
        g = Image.open(f'{GLYPH_DIR}/glyph-{variant}.png').convert('RGBA')
    else:
        a = Image.open(f'{GLYPH_DIR}/glyph-color.png').convert('RGBA').split()[3]
        g = Image.new('RGBA', a.size, (0, 0, 0, 255) if variant == 'mono-black' else (255, 255, 255, 255))
        g.putalpha(a)
    return g.resize((size, size), Image.LANCZOS)


if BRAND:
    for src, col, name in [('lockup-light', NAVY, 'lockup-light'), ('lockup-dark', WHITE, 'lockup-dark')]:
        o = Image.open(f'{BRAND}/{src}.png').convert('RGBA')
        mark = glyph_for('color' if src == 'lockup-light' else 'white', 300) if GLYPH_DIR else o.crop((0, 0, 372, 352))
        if GLYPH_DIR:
            m2 = Image.new('RGBA', (372, 352), (0, 0, 0, 0)); m2.alpha_composite(mark, (36, 26)); mark = m2
        wm = render(240, col, pad=0.0)
        c = Image.new('RGBA', (372 + 44 + wm.width, 352), (0, 0, 0, 0))
        c.paste(mark, (0, 0), mark)
        c.alpha_composite(wm, (416, 56))
        c.save(f'{OUT}/{name}.png')

# 官网 (NeoxCloud apps/web/public/brand): 第三个参数给原 brand 目录, 出到 <out>/web/
#   wordmark-light/dark.png  顶栏字标 (黑 / 白, 高 260)
#   brand-neox-{light,dark,mono-light,mono-dark}.png  左边 mark + 字标, 2034×352 原尺寸画布
WEB = sys.argv[3] if len(sys.argv) > 3 else None
if WEB:
    os.makedirs(f'{OUT}/web', exist_ok=True)
    render(260, BLACK, pad=0.0).save(f'{OUT}/web/wordmark-light.png')
    render(260, WHITE, pad=0.0).save(f'{OUT}/web/wordmark-dark.png')
    # 原图: 左右各留 320 透明边, mark 在 x 320..581 / y 45..307 (262 见方), 字从 x 662 起
    for v, col in [('light', BLACK), ('dark', WHITE), ('mono-light', BLACK), ('mono-dark', WHITE)]:
        o = Image.open(f'{WEB}/brand-neox-{v}.png').convert('RGBA')
        mark = (glyph_for({'light': 'color', 'dark': 'white', 'mono-light': 'mono-black', 'mono-dark': 'mono-white'}[v], 262)
                if GLYPH_DIR else o.crop((320, 45, 582, 307)))
        wm = render(330, col, pad=0.0)
        c = Image.new('RGBA', (662 + wm.width + 320, 352), (0, 0, 0, 0))
        c.paste(mark, (320, 45), mark)
        c.alpha_composite(wm, (662, 176 - 330 // 2))
        c.save(f'{OUT}/web/brand-neox-{v}.png')
print('ok')
