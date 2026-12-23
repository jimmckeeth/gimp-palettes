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
import zipfile
import zlib
from base64 import b64encode
from fnmatch import fnmatchcase
from html import escape
from math import ceil, sqrt
from pathlib import Path
from urllib.parse import quote, urlsplit

from gpl_to_html import GimpPalette

ROOT = Path(__file__).resolve().parent
SITE = ROOT / 'site'
ASSETS = ['style.css', 'app.js', 'vendor']

# Some palettes use fake colors to push the real ones into place.
GAP_NAMES = {'empty', '(empty)', 'separator'}
DEFAULT_COLUMNS = 16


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


def is_gap(color):
    return color.name.lower() in GAP_NAMES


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


def png_data_uri(pal, mode, width, height):
    '''One pixel per color; the browser scales it up.'''
    pixels = [bytearray(width * 4) for _ in range(height)]
    for i, color in enumerate(pal.colors):
        if is_gap(color):
            continue
        if mode == 'rows':
            y, x = divmod(i, width)
        else:
            x, y = divmod(i, height)
        pixels[y][x * 4:x * 4 + 4] = bytes((*color, 255))

    def chunk(kind, data):
        return (struct.pack('>I', len(data)) + kind + data
                + struct.pack('>I', zlib.crc32(kind + data)))

    png = (
        b'\x89PNG\r\n\x1a\n'
        + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0))
        + chunk(b'IDAT', zlib.compress(b''.join(b'\0' + row for row in pixels), 9))
        + chunk(b'IEND', b'')
    )
    return 'data:image/png;base64,' + b64encode(png).decode('ascii')


def load_palettes(directory):
    palettes = []
    for path in sorted(directory.glob('*.gpl')):
        with path.open(encoding='utf-8') as f:
            pal = GimpPalette.new_from_file(f, filename=path.name)
        pal.slug = slugify(path.stem)
        pal.columns = pal.columns or DEFAULT_COLUMNS
        pal.real_colors = [c for c in pal.colors if not is_gap(c)]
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
<a class="preview" href="?palette={slug}" tabindex="-1" aria-hidden="true" data-mode="{mode}">\
<img src="{png}" width="{width}" height="{height}" alt=""></a>
<h3><a class="open" href="?palette={slug}">{name}</a></h3>
<p>{colors}{with_names}</p>
<a class="download" role="button" href="palettes/{file}" download aria-label="Download {name} as a .gpl file">Download .gpl</a>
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

    values = {
        'site_url': escape(site_url),
        'repo_url': escape(repo_url),
        'total': str(len(palettes)),
        'categories': '\n'.join(nav),
        'cards': '\n'.join(cards),
    }
    template = (SITE / 'index.html').read_text(encoding='utf-8')
    return re.sub(r'\{\{(\w+)\}\}', lambda m: values[m.group(1)], template)


def write_zip(filename, paths):
    with zipfile.ZipFile(filename, 'w', zipfile.ZIP_DEFLATED) as z:
        for path in paths:
            # Fixed timestamp, so that the same palettes give the same file.
            info = zipfile.ZipInfo('gimp-palettes/' + path.name, (1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, path.read_bytes())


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
    # Start clean, so that removed or renamed palettes don't linger.
    shutil.rmtree(output / 'palettes', ignore_errors=True)
    (output / 'palettes').mkdir()
    sources = [ROOT / 'palettes' / p.filename for p in palettes]
    for path in sources:
        shutil.copy(path, output / 'palettes')
    write_zip(output / 'gimp-palettes.zip', sources)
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
