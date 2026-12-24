#!/usr/bin/env python3
'''Builds the static website: every palette in palettes/, ready to publish.

The public URL is read from the "[preview]: https://..." line in README.md,
which is the only place a fork has to edit.
'''

import argparse
import json
import os
import re
import shutil
import struct
import sys
import zlib
from base64 import b64encode
from fnmatch import fnmatchcase
from html import escape
from math import ceil, sqrt
from pathlib import Path
from urllib.parse import quote, urlsplit

from gpl_convert import DEFAULT_COLUMNS, FORMATS, is_gap, make_zip, real_colors
from gpl_to_html import GimpPalette, linkify

ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / 'site'
ASSETS = ['style.css', 'common.js', 'app.js', 'vendor']


def slugify(text):
    '''
    >>> slugify('HW-CGA-(4-color-modes)')
    'hw-cga-4-color-modes'
    >>> slugify('RHLPixels_2015-02-21_A')
    'rhlpixels-2015-02-21-a'
    '''
    return re.sub(r'[^a-z0-9]+', '-', text.lower()).strip('-')


def read_link(readme, label):
    '''Returns the URL of a Markdown link reference, or None.

    >>> read_link('x\\n[preview]: https://a.github.io/b/\\n', 'preview')
    'https://a.github.io/b/'
    >>> read_link('no links', 'preview')
    '''
    match = re.search(
        r'^\[' + re.escape(label) + r'\]:\s*<?(\S+?)>?\s*$', readme, re.M | re.I)
    return match and match.group(1)


def site_url_from_preview(url):
    '''
    >>> site_url_from_preview('https://a.github.io/b/index.html')
    'https://a.github.io/b/'
    >>> site_url_from_preview('https://a.github.io/b')
    'https://a.github.io/b/'
    '''
    return re.sub(r'/(index\.html)?$', '', url) + '/'


def repo_url_from_site(url):
    '''Works out the GitHub repository behind a github.io address.

    >>> repo_url_from_site('https://a.github.io/b/')
    'https://github.com/a/b'
    >>> repo_url_from_site('https://a.github.io/')
    'https://github.com/a/a.github.io'
    >>> repo_url_from_site('https://palettes.example.com/')
    '''
    parts = urlsplit(url)
    owner, dot, domain = parts.netloc.partition('.')
    if domain != 'github.io':
        return None
    repo = parts.path.strip('/').split('/')[0] or parts.netloc
    return 'https://github.com/{0}/{1}'.format(owner, repo)


def oklab_lightness_chroma(color):
    '''Perceptual lightness (0..1) and chroma of an sRGB color.

    >>> from gpl_to_html import Color
    >>> [round(x, 2) for x in oklab_lightness_chroma(Color('#ffffff'))]
    [1.0, 0.0]
    >>> [round(x, 2) for x in oklab_lightness_chroma(Color('#ff0000'))]
    [0.63, 0.26]
    '''
    r, g, b = (
        c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
        for c in (x / 255 for x in color)
    )
    l = (0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b) ** (1 / 3)
    m = (0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b) ** (1 / 3)
    s = (0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b) ** (1 / 3)
    lightness = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s
    a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s
    b = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
    return lightness, sqrt(a * a + b * b)


def preview_layout(count, columns):
    '''How to fit a palette in a landscape thumbnail: (mode, columns, rows).

    Tall palettes are turned on their side, very long ones are re-wrapped.
    app.js reverses this to find the color under the pointer.

    >>> preview_layout(32, 8)
    ('rows', 8, 4)
    >>> preview_layout(8, 1)
    ('columns', 8, 1)
    >>> preview_layout(1800, 16)
    ('rows', 60, 30)
    '''
    rows = ceil(count / columns)
    if rows <= columns:
        return 'rows', columns, rows
    if rows <= 4 * columns or count <= 64:
        return 'columns', rows, columns
    columns = ceil(sqrt(count * 2))
    return 'rows', columns, ceil(count / columns)


def png(width, height, color_type, rows):
    def chunk(kind, data):
        return (struct.pack('>I', len(data)) + kind + data
                + struct.pack('>I', zlib.crc32(kind + data)))

    return (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, color_type, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress(b''.join(b'\0' + row for row in rows), 9))
        + chunk(b'IEND', b'')
    )


def pixel_grid(pal, mode, width, height, blank, to_pixel):
    grid = [[blank] * width for _ in range(height)]
    for i, color in enumerate(pal.colors):
        y, x = divmod(i, width) if mode == 'rows' else reversed(divmod(i, height))
        if not is_gap(color):
            grid[y][x] = to_pixel(color)
    return grid


def png_data_uri(pal, mode, width, height):
    '''One pixel per color; the browser scales it up.'''
    grid = pixel_grid(pal, mode, width, height, bytes(4), lambda c: bytes((*c, 255)))
    data = png(width, height, 6, [b''.join(row) for row in grid])
    return 'data:image/png;base64,' + b64encode(data).decode('ascii')


def social_image(pal):
    '''The picture that appears when someone shares the page of a palette.'''
    width, height, background = 1200, 630, bytes((240, 240, 240))
    mode, columns, rows = preview_layout(len(pal.colors), pal.columns)
    size = max(1, min((width - 80) // columns, (height - 80) // rows))
    left = (width - size * columns) // 2
    top = (height - size * rows) // 2
    lines = [background * width] * top
    for row in pixel_grid(pal, mode, columns, rows, background, bytes):
        line = background * left + b''.join(color * size for color in row)
        lines += [line.ljust(width * 3, background[:1])] * size
    lines += [background * width] * (height - len(lines))
    return png(width, height, 2, lines)


def load_palettes(directory):
    palettes = []
    for path in sorted(directory.glob('*.gpl')):
        with path.open(encoding='utf-8') as f:
            pal = GimpPalette.new_from_file(f, filename=path.name)
        pal.slug = slugify(path.stem)
        pal.columns = pal.columns or DEFAULT_COLUMNS
        pal.real_colors = real_colors(pal)
        if not pal.real_colors:
            sys.exit('{0}: has no colors'.format(path))
        palettes.append(pal)
    slugs = {}
    for pal in palettes:
        if pal.slug in slugs:
            sys.exit('{0} and {1} would share the same link, rename one'.format(
                slugs[pal.slug], pal.filename))
        slugs[pal.slug] = pal.filename
    palettes.sort(key=lambda pal: pal.name.lower())
    return palettes


def assign_categories(palettes, categories):
    '''Puts each palette in the first category with a matching pattern.'''
    for pal in palettes:
        for category in categories:
            if any(fnmatchcase(pal.filename, p) for p in category['match']):
                pal.category = category
                break
        else:
            sys.exit('{0}: matches no category'.format(pal.filename))


def palette_to_json(pal):
    data = {
        'slug': pal.slug,
        'name': pal.name,
        'file': pal.filename,
        'category': pal.category['name'],
        'columns': pal.columns,
        'comments': [c for c in pal.comments if c],
        'hex': ''.join(c.rrggbb for c in pal.colors),
    }
    names = ['' if c.name == 'Untitled' else c.name for c in pal.colors]
    if any(names):
        data['names'] = names
    gaps = [i for i, c in enumerate(pal.colors) if is_gap(c)]
    if gaps:
        data['gaps'] = gaps
    return data


def plural(count, noun):
    return '{0:,} {1}{2}'.format(count, noun, '' if count == 1 else 's')


def palette_to_card(pal):
    count = len(pal.real_colors)
    named = any(c.name != 'Untitled' for c in pal.real_colors)
    lch = [oklab_lightness_chroma(c) for c in pal.real_colors]
    mode, width, height = preview_layout(len(pal.colors), pal.columns)
    return '''\
<article class="card" id="{slug}" data-category="{category}" data-count="{count}" data-named="{named}" \
data-lightness="{lightness:.3f}" data-chroma="{chroma:.3f}" data-text="{text}">
<a class="preview" href="palette/{slug}/" tabindex="-1" aria-hidden="true" data-mode="{mode}">\
<img src="{png}" width="{width}" height="{height}" alt=""></a>
<h3><a class="open" href="palette/{slug}/">{name}</a></h3>
<p>{colors}{with_names}</p>
<a class="download" role="button" href="palettes/{file}" download aria-label="Download {name}, .gpl file">Download .gpl</a>
</article>'''.format(
        slug=pal.slug,
        category=pal.category['id'],
        count=count,
        named=int(named),
        lightness=sum(l for l, c in lch) / count,
        chroma=sum(c for l, c in lch) / count,
        text=escape(' '.join(
            [pal.name, pal.category['name']] + pal.comments).lower()),
        mode=mode,
        png=png_data_uri(pal, mode, width, height),
        width=width,
        height=height,
        name=escape(pal.name),
        colors=plural(count, 'color'),
        with_names=', named' if named else '',
        file=quote(pal.filename),
    )


def render(template, values):
    '''Fills in the {{placeholders}}, which can also be other templates.'''
    def replace(match):
        name = match.group(1)
        return values[name] if name in values else render(name + '.html', values)
    text = (SITE / template).read_text(encoding='utf-8')
    return re.sub(r'\{\{(\w+)\}\}', replace, text).rstrip('\n')


def render_index(palettes, categories, site_url, repo_url):
    nav, cards = [], []
    for category in categories:
        members = [p for p in palettes if p.category is category]
        if not members:
            continue
        name = escape(category['name'])
        nav.append(
            '<li><a href="?category={0}" data-category="{0}">{1} <small>{2}</small></a></li>'
            .format(category['id'], name, len(members)))
        cards.append('<h2 class="group" data-category="{0}">{1}</h2>'.format(
            category['id'], name))
        cards.extend(palette_to_card(p) for p in members)

    return render('index.html', {
        'title': 'GIMP palettes',
        'description': '{0} color palettes to preview and download, for GIMP, Aseprite,'
                       ' Krita, Inkscape, Adobe, Affinity and paint.net.'.format(len(palettes)),
        'root': '',
        'page_url': escape(site_url),
        'image_url': escape(site_url + 'social.png'),
        'repo_url': escape(repo_url),
        'total': str(len(palettes)),
        'categories': '\n'.join(nav),
        'cards': '\n'.join(cards),
        # app.js fills these in, for the palette in the zoom.
        'gpl': '', 'adobe': '', 'aseprite': '', 'paintnet': '', 'paintnet_label': '.txt',
    })


def render_page(pal, site_url, repo_url):
    colors = []
    for number, color in enumerate(pal.colors, 1):
        if is_gap(color):
            continue
        colors.append(
            '<li id="c{0}" style="--c:{1}"><b>{2}</b><button type="button">{3}</button>'
            '<button type="button">{1}</button></li>'.format(
                number, color.prrggbb,
                'Color {0}'.format(number) if color.name == 'Untitled' else escape(color.name),
                ', '.join(str(x) for x in color)))
    mode, width, height = preview_layout(len(pal.colors), pal.columns)
    count = plural(len(pal.real_colors), 'color')
    root = '../../'
    page_url = '{0}palette/{1}/'.format(escape(site_url), pal.slug)
    values = {
        'title': escape(pal.name) + ' – GIMP palettes',
        'description': escape('{0}: {1}. Preview it, copy its colors, or download it for GIMP,'
                              ' Adobe, Affinity, Aseprite or paint.net.'.format(pal.name, count)),
        'root': root,
        'page_url': page_url,
        'image_url': page_url + 'preview.png',
        'repo_url': escape(repo_url),
        'slug': pal.slug,
        'name': escape(pal.name),
        'summary': '{0}, {1} per row.'.format(count, pal.columns),
        'category': escape(pal.category['name']),
        'category_id': pal.category['id'],
        'file': quote(pal.filename),
        'png': png_data_uri(pal, mode, width, height),
        'width': str(width),
        'height': str(height),
        'comments': '\n'.join('<p class="comment">{0}</p>'.format(linkify(escape(c)))
                              for c in pal.comments if c),
        'colors': '\n'.join(colors),
        'gpl': root + 'palettes/' + quote(pal.filename),
    }
    for name, (extension, _) in pal.converted.items():
        values[name] = '{0}{1}/{2}.{3}'.format(
            root, name, quote(Path(pal.filename).stem), extension)
    values['paintnet_label'] = '.' + pal.converted['paintnet'][0]
    return render('palette.html', values)


def fresh_directory(path):
    '''Starts clean, so that removed or renamed palettes don't linger.'''
    shutil.rmtree(path, ignore_errors=True)
    path.mkdir()


def build(output):
    readme = (ROOT / 'README.md').read_text(encoding='utf-8')
    preview = read_link(readme, 'preview')
    if not preview:
        sys.exit('README.md: missing the "[preview]: https://..." link')
    site_url = site_url_from_preview(preview)
    repo_url = read_link(readme, 'repository') or repo_url_from_site(site_url)
    if not repo_url:
        sys.exit('README.md: {0} is not a github.io address, so please also add'
                 ' a "[repository]: https://github.com/..." link'.format(site_url))

    # Set by GitHub Actions. Helps new forks notice what they have to edit.
    actual = os.environ.get('GITHUB_REPOSITORY')
    if actual and not repo_url.lower().endswith('github.com/' + actual.lower()):
        print('::warning file=README.md::The [preview] link points to {0}, but this'
              ' is {1}. Update it to your own address.'.format(repo_url, actual))

    categories = json.loads((SITE / 'categories.json').read_text(encoding='utf-8'))
    palettes = load_palettes(ROOT / 'palettes')
    assign_categories(palettes, categories)

    output.mkdir(parents=True, exist_ok=True)
    (output / 'index.html').write_text(
        render_index(palettes, categories, site_url, repo_url), encoding='utf-8')
    (output / 'palettes.json').write_text(
        json.dumps([palette_to_json(p) for p in palettes],
                   ensure_ascii=False, separators=(',', ':')),
        encoding='utf-8')
    for name in ASSETS:
        source = SITE / name
        if source.is_dir():
            shutil.copytree(source, output / name, dirs_exist_ok=True)
        else:
            shutil.copy(source, output / name)

    fresh_directory(output / 'palettes')
    files = [(p.filename, (ROOT / 'palettes' / p.filename).read_bytes()) for p in palettes]
    for filename, data in files:
        (output / 'palettes' / filename).write_bytes(data)
    (output / 'gimp-palettes.zip').write_bytes(make_zip(
        ('gimp-palettes/' + filename, data) for filename, data in files))

    for pal in palettes:
        pal.converted = {}
    for name, convert in FORMATS.items():
        fresh_directory(output / name)
        files = []
        for pal in palettes:
            stem = Path(pal.filename).stem
            extension, data = pal.converted[name] = convert(pal, stem)
            files.append(('{0}.{1}'.format(stem, extension), data))
            (output / name / files[-1][0]).write_bytes(data)
        folder = 'gimp-palettes-' + name
        (output / (folder + '.zip')).write_bytes(make_zip(
            ('{0}/{1}'.format(folder, filename), data) for filename, data in files))

    fresh_directory(output / 'palette')
    for pal in palettes:
        directory = output / 'palette' / pal.slug
        directory.mkdir()
        (directory / 'index.html').write_text(
            render_page(pal, site_url, repo_url), encoding='utf-8')
        (directory / 'preview.png').write_bytes(social_image(pal))
    # The index borrows the picture of a colorful palette.
    featured = max(palettes, key=lambda p: (min(256, p.how_many_unique_colors()), p.slug))
    (output / 'social.png').write_bytes(social_image(featured))
    urls = [site_url] + ['{0}palette/{1}/'.format(site_url, p.slug) for p in palettes]
    (output / 'sitemap.txt').write_text('\n'.join(urls) + '\n', encoding='utf-8')
    print('Built {0} palettes into {1}/ for {2}'.format(
        len(palettes), output, site_url))


def main():
    parser = argparse.ArgumentParser(
        description='Builds the static website with all the palettes.',
        formatter_class=argparse.ArgumentDefaultsHelpFormatter)
    parser.add_argument('-o', '--output', type=Path, default=Path('public'),
                        help='Output directory')
    parser.add_argument('-t', '--test', action='store_true',
                        help='Run the self-test (doctest) of this script')
    options = parser.parse_args()
    if options.test:
        import doctest
        sys.exit(1 if doctest.testmod().failed else 0)
    build(options.output)


if __name__ == '__main__':
    main()
