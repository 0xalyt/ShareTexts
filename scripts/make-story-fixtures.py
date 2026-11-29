"""Original story artwork, licensed stand-in photographs and cached colour fields.

Offline authoring only. Requires Pillow and fonttools[woff]. Existing fixtures
are preserved: a captured transfer's bytes and its visible file size must agree.
"""
from argparse import ArgumentParser
from io import BytesIO
from pathlib import Path
from urllib.request import Request, urlopen
from urllib.parse import quote
import json
import zipfile
import subprocess

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'film' / 'out'


def materials():
    folder = OUT / 'story-materials'
    folder.mkdir(parents=True, exist_ok=True)
    for theme, colours in [('light', ['#2056ff', '#ff765e', '#ffbd7e']),
                           ('dark', ['#173bcb', '#bd3e41', '#8b472a'])]:
        for name, size, colour in zip(['blue', 'coral', 'gold'],
                                      [(1700, 1250), (1600, 1100), (1250, 950)], colours):
            target = folder / f'{name}-{theme}.png'
            if target.exists():
                continue
            pad = 270  # three sigma, matching the original CSS blur(90px)
            width, height = size
            mask = Image.new('L', (width + pad * 2, height + pad * 2))
            ImageDraw.Draw(mask).ellipse((pad, pad, pad + width, pad + height), fill=255)
            mask = mask.filter(ImageFilter.GaussianBlur(90))
            image = Image.new('RGB', mask.size, colour)
            # Blur alpha, not the RGB channels: avoid dark premultiplied fringes.
            image.putalpha(mask)
            image.save(target, optimize=True)


def fixtures():
    folder = OUT / 'story-fixtures'
    folder.mkdir(parents=True, exist_ok=True)
    photos = {
        'Cover photo.jpg': 'photo-1464822759023-fed622ff2c3b',
        'Lake photo.jpg': 'photo-1470770841072-f978cf4d019e',
        'Trail photo.jpg': 'photo-1501785888041-af3ef285b470',
    }
    sources = []
    for name, photo in photos.items():
        url = f'https://images.unsplash.com/{photo}?auto=format&fit=crop&w=1800&q=92'
        target = folder / name
        if not target.exists():
            request = Request(url, headers={'User-Agent': 'ShareTexts-film-authoring/1.0'})
            with urlopen(request, timeout=60) as response:
                image = Image.open(BytesIO(response.read())).convert('RGB')
            image.save(target, quality=95)
        sources.append({'file': name, 'source': url,
                        'license': 'https://help.unsplash.com/en/articles/2511245-unsplash-license'})

    paper = folder / 'weekend-cover.jpg'
    document = folder / 'Weekend plans.pdf'
    if not paper.exists() or not document.exists():
        from fontTools.ttLib import TTFont
        font_path = folder / 'Allo-artwork.ttf'
        if not font_path.exists():
            font = TTFont(ROOT / 'public/fonts/AlloVariable.woff2')
            font.flavor = None
            font.save(font_path)
        font = lambda size: ImageFont.truetype(str(font_path), size)
        page = Image.new('RGB', (1240, 1754), '#f2efe6')
        draw = ImageDraw.Draw(page)
        draw.rectangle((0, 0, 1240, 700), fill='#e84c31')
        draw.text((88, 95), 'THE WEEKEND', font=font(100), fill='#fff9ed')
        draw.text((88, 230), 'PLAN', font=font(186), fill='#fff9ed')
        draw.text((90, 540), 'OUTSIDE. AT LAST.', font=font(52), fill='#fff9ed')
        for y, day, line in [(790, 'FRIDAY', 'Pack light. Leave the city.'),
                             (1020, 'SATURDAY', 'A long walk. A cold lake.'),
                             (1250, 'SUNDAY', 'Coffee. The slow way home.')]:
            draw.text((90, y), day, font=font(47), fill='#df4a31')
            draw.text((90, y + 78), line, font=font(43), fill='#26272b')
        draw.text((90, 1595), 'A FEW DAYS WELL SPENT.', font=font(28), fill='#868075')
        if not paper.exists():
            page.save(paper, quality=95)
        if not document.exists():
            page.save(document, 'PDF', resolution=150)
    sources.append({'file': 'Weekend plans.pdf', 'source': 'Original ShareTexts editorial artwork; Allo OFL font'})
    archive = folder / 'Weekend assets.zip'
    if not archive.exists():
        with zipfile.ZipFile(archive, 'w', zipfile.ZIP_DEFLATED) as bundle:
            bundle.write(folder / 'Weekend plans.pdf', 'Weekend plans.pdf')
            bundle.writestr('Read me.txt', 'The weekend plan. Photos, notes and an itinerary for the trip.\n')
    sources.append({'file': archive.name, 'source': 'Original ShareTexts itinerary and notes'})
    movie = folder / 'Launch — NASA.mp4'
    nasa_id = 'Artemis I Launch 2022 CU tracking from Press Site_compressed'
    nasa_collection = f'https://images-assets.nasa.gov/video/{nasa_id}/collection.json'
    if not movie.exists():
        original = folder / 'Artemis-I-NASA-source.mp4'
        if not original.exists():
            url = f'https://images-assets.nasa.gov/video/{nasa_id}/{nasa_id}~large.mp4'
            with urlopen(quote(url, safe=':/'), timeout=60) as response, original.open('wb') as target:
                while block := response.read(1024 * 1024):
                    target.write(block)
        subprocess.run(['ffmpeg', '-y', '-hide_banner', '-loglevel', 'error', '-ss', '52', '-i', str(original),
                        '-t', '5', '-vf', 'setpts=PTS/2.5,scale=1280:720', '-r', '30', '-an', '-c:v', 'libx264',
                        '-crf', '19', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', str(movie)], check=True)
    sources.append({'file': movie.name, 'source': quote(nasa_collection, safe=':/'),
                    'excerpt': '52–64.5 seconds retimed 2.5×; muted; 1280×720/30 fps',
                    'license': 'https://www.nasa.gov/nasa-brand-center/images-and-media/'})
    (folder / 'sources.json').write_text(json.dumps(sources, indent=2) + '\n')


if __name__ == '__main__':
    parser = ArgumentParser()
    parser.add_argument('--materials-only', action='store_true')
    args = parser.parse_args()
    materials()
    if not args.materials_only:
        fixtures()
    print('Story materials ready' if args.materials_only else 'Story fixtures and materials ready')
