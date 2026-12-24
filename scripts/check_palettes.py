#!/usr/bin/env python3
'''Checks that the palettes follow the conventions explained in README.md.'''

import argparse
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_COLUMNS = 16
COLOR_RE = re.compile(r'\s*(\d+)\s+(\d+)\s+(\d+)(?:\s(.*))?$')


def clean(text):
    '''Returns the palette with the fixable problems fixed.

    >>> print(clean("GIMP Palette\\nName: A \\n# Hi\\n001 2 255 Robin'S Egg\\n9\\t9\\t9\\t").replace('\\t', '|'), end='')
    GIMP Palette
    Name: A
    Columns: 16
    # Hi
      1   2 255|Robin's Egg
      9   9   9
    '''
    lines = []
    for line in text.splitlines():
        match = COLOR_RE.match(line)
        if match:
            r, g, b, name = match.groups()
            line = '{0:>3} {1:>3} {2:>3}'.format(int(r), int(g), int(b))
            name = re.sub(r"(?<=[a-z])'S\b", "'s", (name or '').rstrip())
            if name:
                line += '\t' + name
        lines.append(line.rstrip())
    if not any(line.startswith('Columns:') for line in lines):
        at = 1 + max(i for i, line in enumerate(lines[:3])
                     if line.startswith(('GIMP Palette', 'Name:')))
        lines.insert(at, 'Columns: {0}'.format(DEFAULT_COLUMNS))
    return '\n'.join(lines) + '\n'


def problems(text):
    '''Returns what has to be fixed by hand.

    >>> problems('GIMP Palette\\nName: A\\n  1   2 256\\n')
    ['line 3: values go from 0 to 255']
    >>> problems('Name: A\\noops\\n')
    ['line 1: should be "GIMP Palette"', 'line 2: not a color', 'has no colors']
    '''
    found = []
    lines = text.splitlines()
    colors = 0
    if not lines or lines[0].strip() != 'GIMP Palette':
        found.append('line 1: should be "GIMP Palette"')
    if not any(re.match(r'Name:\s*\S', line) for line in lines):
        found.append('has no "Name:"')
    for number, line in enumerate(lines, 1):
        match = COLOR_RE.match(line)
        if match:
            colors += 1
            if any(int(value) > 255 for value in match.groups()[:3]):
                found.append('line {0}: values go from 0 to 255'.format(number))
        elif line.strip() and not line.startswith(
                ('GIMP Palette', 'Name:', 'Columns:', 'Channels:', '#')):
            found.append('line {0}: not a color'.format(number))
    if not colors:
        found.append('has no colors')
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('-f', '--fix', action='store_true',
                        help='Rewrite the files, fixing the formatting')
    parser.add_argument('-t', '--test', action='store_true',
                        help='Run the self-test (doctest) of this script')
    parser.add_argument('palettes', type=Path, nargs='*',
                        help='GIMP Palette files (default: all in palettes/)')
    options = parser.parse_args()
    if options.test:
        import doctest
        sys.exit(1 if doctest.testmod().failed else 0)

    failed = False
    paths = options.palettes or sorted((ROOT / 'palettes').glob('*.gpl'))
    if not paths:
        parser.error('No .gpl files found in {}'.format(ROOT / 'palettes'))
    for path in paths:
        text = path.read_bytes().decode('utf-8')
        found = problems(text)
        if not found and clean(text) != text:
            if options.fix:
                path.write_bytes(clean(text).encode('utf-8'))
                print('{0}: fixed'.format(path.name))
            else:
                found = ['formatting, run ./scripts/check_palettes.py --fix']
        for problem in found:
            failed = True
            print('{0}: {1}'.format(path.name, problem))
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
