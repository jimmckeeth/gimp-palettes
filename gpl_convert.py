#!/usr/bin/env python3
'''Converts GIMP palettes to the formats of other applications.'''

import argparse
import io
import struct
import sys
import zipfile
import zlib
from math import ceil
from pathlib import Path

from gpl_to_html import GimpPalette

# Some palettes use fake colors to push the real ones into place.
GAP_NAMES = {'empty', '(empty)', 'separator'}
DEFAULT_COLUMNS = 16
PAINTNET_MAX = 96


def is_gap(color):
    return color.name.lower() in GAP_NAMES


def real_colors(pal):
    return [c for c in pal.colors if not is_gap(c)]


def color_name(color):
    return color.pRRGGBB if color.name == 'Untitled' else color.name


def to_ase(pal):
    '''Adobe Swatch Exchange, for Adobe and Affinity applications.

    Not to be confused with Aseprite, which also uses the .ase extension.
    '''
    def text(value):
        data = value.encode('utf-16-be') + b'\0\0'
        return struct.pack('>H', len(data) // 2) + data

    def block(kind, data):
        return struct.pack('>HI', kind, len(data)) + data

    colors = real_colors(pal)
    blocks = [block(0xC001, text(pal.name))]
    for color in colors:
        blocks.append(block(0x0001, (
            text(color_name(color)) + b'RGB '
            + struct.pack('>fff', *(x / 255 for x in color))
            + struct.pack('>H', 2))))  # 2 = a normal color, not a spot one.
    blocks.append(block(0xC002, b''))
    return b'ASEF' + struct.pack('>HHI', 1, 0, len(blocks)) + b''.join(blocks)


def to_aseprite(pal):
    '''A sprite with one pixel per color, that carries the palette.

    https://github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md
    '''
    def text(value):
        data = value.encode('utf-8')
        return struct.pack('<H', len(data)) + data

    def chunk(kind, data):
        return struct.pack('<IH', len(data) + 6, kind) + data

    colors = real_colors(pal)
    width = min(pal.columns or DEFAULT_COLUMNS, len(pal.colors))
    height = ceil(len(pal.colors) / width)
    pixels = b''.join(b'\0\0\0\0' if is_gap(c) else bytes((*c, 255))
                      for c in pal.colors).ljust(width * height * 4, b'\0')

    entries = b''.join(
        struct.pack('<H4B', c.name != 'Untitled', *c, 255)
        + (text(c.name) if c.name != 'Untitled' else b'')
        for c in colors)
    chunks = [
        chunk(0x2019, struct.pack('<III8x', len(colors), 0, len(colors) - 1) + entries),
        # A normal layer, visible and editable.
        chunk(0x2004, struct.pack('<HHHHHHB3x', 3, 0, 0, 0, 0, 0, 255) + text('Palette')),
        # A compressed image, covering the whole sprite.
        chunk(0x2005, struct.pack('<HhhBHh5xHH', 0, 0, 0, 255, 2, 0, width, height)
              + zlib.compress(pixels, 9)),
    ]
    frame = b''.join(chunks)
    frame = struct.pack('<IHHH2xI', len(frame) + 16, 0xF1FA, len(chunks), 100,
                        len(chunks)) + frame
    header = struct.pack(
        '<IHHHHHIH8xB3xHBBhhHH84x', 128 + len(frame), 0xA5E0, 1, width, height,
        32, 1, 100, 0, min(len(colors), 0xFFFF), 1, 1, 0, 0, 16, 16)
    return header + frame


def to_paintnet(pal, stem):
    '''Returns (extension, data).

    paint.net only reads the first 96 colors of a palette, so longer ones
    become a zip with several files.
    '''
    colors = real_colors(pal)
    parts = [colors[i:i + PAINTNET_MAX] for i in range(0, len(colors), PAINTNET_MAX)]

    def part_text(number, part):
        title = pal.name
        if len(parts) > 1:
            title += ' ({0} of {1})'.format(number, len(parts))
        lines = ['; paint.net Palette File', '; ' + title, '; Colors: {0}'.format(len(part))]
        lines += ['FF' + c.RRGGBB for c in part]
        return ('\r\n'.join(lines) + '\r\n').encode('utf-8')

    if len(parts) == 1:
        return 'txt', part_text(1, parts[0])
    digits = len(str(len(parts)))
    return 'zip', make_zip(
        ('{0}-{1:0{2}}.txt'.format(stem, number, digits), part_text(number, part))
        for number, part in enumerate(parts, 1))


def make_zip(files):
    '''Zips (name, bytes) pairs. The same input always gives the same zip.'''
    output = io.BytesIO()
    with zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as z:
        for name, data in files:
            info = zipfile.ZipInfo(name, (1980, 1, 1, 0, 0, 0))
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o644 << 16
            z.writestr(info, data)
    return output.getvalue()


# Each one returns (extension, data).
FORMATS = {
    'adobe': lambda pal, stem: ('ase', to_ase(pal)),
    'aseprite': lambda pal, stem: ('aseprite', to_aseprite(pal)),
    'paintnet': to_paintnet,
}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('-f', '--format', choices=FORMATS, required=True)
    parser.add_argument('-d', '--output-dir', type=Path, default=Path('.'),
                        help='Directory for the converted files (default: .)')
    parser.add_argument('palettes', type=Path, nargs='+',
                        help='GIMP Palette files (*.gpl)')
    options = parser.parse_args()
    options.output_dir.mkdir(parents=True, exist_ok=True)
    for path in options.palettes:
        with path.open(encoding='utf-8') as f:
            pal = GimpPalette.new_from_file(f, filename=path.name)
        if not real_colors(pal):
            sys.exit('{0}: has no colors'.format(path))
        extension, data = FORMATS[options.format](pal, path.stem)
        output = options.output_dir / '{0}.{1}'.format(path.stem, extension)
        output.write_bytes(data)
        print(output)


if __name__ == '__main__':
    main()
