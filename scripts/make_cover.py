#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""国鸿品牌文章封面生成器。
用法:
  make_cover.py --base <底图或 gradient> --out <输出> --tag <副标题> --theme <green|red|gold|blue>
示例:
  make_cover.py --base gradient --out outputs/cover_test.png --tag "田园研学 · 国鸿生态园" --theme green
"""
import os, argparse
from PIL import Image, ImageDraw, ImageFont

parser = argparse.ArgumentParser()
parser.add_argument('--base', default='gradient', help='底图路径，或 gradient 使用渐变')
parser.add_argument('--out', default='outputs/cover_latest.png', help='输出路径')
parser.add_argument('--tag', default='', help='副标题/文章标题（较短）')
parser.add_argument('--theme', default='green', choices=['green','red','gold','blue'], help='渐变主题')
args = parser.parse_args()

LOGO = 'outputs/promo-runs/2026-07-16-guohong-ecopark/assets/logo.png'
FONT = 'C:/Windows/Fonts/msyh.ttc'
W, H = 1080, 608
GREEN = (14, 120, 58)

THEMES = {
    'green': ((20, 95, 55), (120, 175, 130)),     # 生态园/农场/食安
    'red':   ((160, 30, 30), (230, 120, 120)),    # 品牌/节日
    'gold':  ((180, 130, 30), (245, 220, 150)),   # 丰收/食谱
    'blue':  ((25, 85, 130), (120, 170, 205)),    # 研学/亲子
}

def draw_gradient(draw, c1, c2):
    for y in range(H):
        r = int(c1[0] + (c2[0]-c1[0]) * y / H)
        g = int(c1[1] + (c2[1]-c1[1]) * y / H)
        b = int(c1[2] + (c2[2]-c1[2]) * y / H)
        draw.line([(0, y), (W, y)], fill=(r, g, b))

out_dir = os.path.dirname(args.out) or '.'
os.makedirs(out_dir, exist_ok=True)

img = Image.new('RGBA', (W, H), (255, 255, 255, 255))
draw = ImageDraw.Draw(img, 'RGBA')

base_path = args.base
if os.path.exists(base_path) and base_path.lower() != 'gradient':
    base = Image.open(base_path).convert('RGB')
    bw, bh = base.size
    target = W / H
    if bw / bh > target:
        nw = int(bh * target); x = (bw - nw) // 2
        base = base.crop((x, 0, x + nw, bh))
    else:
        nh = int(bw / target); y = (bh - nh) // 2
        base = base.crop((0, y, bw, y + nh))
    base = base.resize((W, H), Image.LANCZOS)
    img = base.convert('RGBA')
    draw = ImageDraw.Draw(img, 'RGBA')
    draw.rectangle([0, 0, W, 120], fill=(0, 0, 0, 70))
    draw.rectangle([0, H-200, W, H], fill=(0, 0, 0, 120))
else:
    c1, c2 = THEMES.get(args.theme, THEMES['green'])
    draw_gradient(draw, c1, c2)
    draw.ellipse([W-260, -80, W+40, 220], fill=(255, 255, 255, 18))
    draw.ellipse([-120, H-240, 200, H+80], fill=(255, 255, 255, 12))
    draw.rectangle([0, 0, W, 110], fill=(0, 0, 0, 55))
    draw.rectangle([0, H-180, W, H], fill=(0, 0, 0, 100))

# LOGO 左上
try:
    logo = Image.open(LOGO).convert('RGBA')
    lw, lh = logo.size
    nh = 60
    nw = int(lw * nh / lh)
    logo = logo.resize((nw, nh), Image.LANCZOS)
    img.paste(logo, (34, 26), logo)
except Exception as e:
    print('logo warn:', e)

# 口号
font = ImageFont.truetype(FONT, 36)
slogan = '有国鸿·食无忧'
bbox = draw.textbbox((0, 0), slogan, font=font)
tw = bbox[2] - bbox[0]
sx, sy = W - tw - 38, H - 68
for dx, dy in [(-1,0),(1,0),(0,-1),(0,1)]:
    draw.text((sx+dx, sy+dy), slogan, font=font, fill=(0,0,0,90))
draw.text((sx, sy), slogan, font=font, fill=(255, 255, 255, 245))
draw.rectangle([sx, sy + 44, sx + 70, sy + 50], fill=GREEN + (230,))

# 副标题
if args.tag:
    f2 = ImageFont.truetype(FONT, 30)
    tx, ty = 38, H - 68
    for dx, dy in [(-1,0),(1,0),(0,-1),(0,1)]:
        draw.text((tx+dx, ty+dy), args.tag, font=f2, fill=(0,0,0,80))
    draw.text((tx, ty), args.tag, font=f2, fill=(255, 255, 255, 230))

if not os.path.splitext(args.out)[1]:
    args.out += '.png'
img.convert('RGB').save(args.out, quality=90)
print('saved', args.out, img.size, 'theme=' + args.theme)
