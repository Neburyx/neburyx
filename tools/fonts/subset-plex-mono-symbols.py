#!/usr/bin/env python3
"""Makes apps/web/src/fonts/plex-mono-symbols-400.woff2 and -500.woff2: the symbols in apps/web/src/fonts/plex-mono-symbols.txt,
which the packaged IBM Plex Mono subsets leave out, cut from IBM Plex Mono Regular and Medium.

The licence reserves the font name "Plex", and a subset is a Modified Version under it, so each file is renamed "Neburyx Mono
Symbols" in its name table (family, subfamily, unique ID, full name, PostScript name and, for Medium, the typographic family and
subfamily); the copyright, trademark and licence records stay, and no other record names Plex.
fonts.css declares it under that name, after 'IBM Plex Mono' in the monospace stack.

Source of the committed files:
  - IBM Plex Mono 2.5.0 (font version 2.005), the release archive ibm-plex-mono.zip from
    https://github.com/IBM/plex/releases/tag/%40ibm%2Fplex-mono%402.5.0, 6,940,652 bytes, sha256
    6d23f01257663d8cc49a0d64c22ced630b79e0e2a0ac08a0da86e9a38bbc481c (the digest GitHub publishes for the asset).
    SIL Open Font License 1.1, Reserved Font Name "Plex".
  - ibm-plex-mono/fonts/complete/ttf/IBMPlexMono-Regular.ttf and IBMPlexMono-Medium.ttf from that archive. Their advance width
    is 600 units of 1,000, as in the packaged @fontsource/ibm-plex-mono 5.3.0 files.
  - fontTools 4.60.2 with brotli 1.2.1, installed by hand in a throwaway virtual environment, not a repository dependency:
      python3 -m venv <venv> && <venv>/bin/pip install fonttools==4.60.2 brotli==1.2.1

Usage, from the repository root, with the archive kept outside the repository:
  <venv>/bin/python -I tools/fonts/subset-plex-mono-symbols.py --archive <folder>/ibm-plex-mono.zip

It refuses an archive of another size or checksum, and fails, naming them, when a font lacks any code point of the list, so
a symbol IBM Plex Mono does not have is never listed as served from these files. The weights cut are the two the packaged
IBM Plex Mono files are loaded in, Regular and Medium.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import pathlib
import sys
import zipfile

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = pathlib.Path(__file__).resolve().parents[2]
LIST = ROOT / 'apps/web/src/fonts/plex-mono-symbols.txt'
FAMILY = 'Neburyx Mono Symbols'
# by weight: the style in the archive's file name, and the name records that carry the font's own name (family, subfamily,
# unique ID, full name, PostScript name, typographic family and subfamily), set as IBM sets them for that style
WEIGHTS = {
    400: ('Regular', {1: FAMILY, 2: 'Regular', 3: f'{FAMILY} Regular 2.005', 4: f'{FAMILY} Regular', 6: 'NeburyxMonoSymbols-Regular'}),
    500: ('Medium', {1: f'{FAMILY} Medium', 2: 'Regular', 3: f'{FAMILY} Medium 2.005', 4: f'{FAMILY} Medium', 6: 'NeburyxMonoSymbols-Medium', 16: FAMILY, 17: 'Medium'}),
}
DROPPED = (16, 17, 18, 21, 22)
# the only record kept that names Plex: IBM's trademark notice
TRADEMARK = 7
ARCHIVE_SIZE = 6_940_652
ARCHIVE_SHA256 = '6d23f01257663d8cc49a0d64c22ced630b79e0e2a0ac08a0da86e9a38bbc481c'
FONTS_IN_ARCHIVE = 'ibm-plex-mono/fonts/complete/ttf/IBMPlexMono-{style}.ttf'


def code_points() -> list[int]:
    points = []
    for line in LIST.read_text(encoding='utf-8').splitlines():
        entry = line.split('#', 1)[0].strip()
        if entry:
            points.append(int(entry.removeprefix('U+'), 16))
    return sorted(set(points))


def release(archive: pathlib.Path) -> zipfile.ZipFile:
    data = archive.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if len(data) != ARCHIVE_SIZE or digest != ARCHIVE_SHA256:
        raise SystemExit(f'{archive}: {len(data)} bytes, sha256 {digest}; expected {ARCHIVE_SIZE} bytes, sha256 {ARCHIVE_SHA256}')
    return zipfile.ZipFile(io.BytesIO(data))


def rename(font: TTFont, renamed: dict[int, str]) -> None:
    table = font['name']
    table.names = [record for record in table.names if record.nameID not in DROPPED and record.nameID not in renamed]
    for name_id, text in renamed.items():
        table.setName(text, name_id, 3, 1, 0x409)
    left = [f'{record.nameID}: {record.toUnicode()}' for record in table.names if record.nameID != TRADEMARK and 'Plex' in record.toUnicode()]
    if left:
        raise SystemExit(f'the name table still names Plex: {left}')


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--archive', required=True, type=pathlib.Path, help='ibm-plex-mono.zip from the release')
    points = code_points()
    with release(parser.parse_args().archive) as archive:
        sources = {weight: archive.read(FONTS_IN_ARCHIVE.format(style=style)) for weight, (style, _) in WEIGHTS.items()}
    fonts = {weight: TTFont(io.BytesIO(source), recalcTimestamp=False) for weight, source in sources.items()}
    lacking = False
    for weight, font in fonts.items():
        cmap = font.getBestCmap()
        missing = [p for p in points if p not in cmap]
        if missing:
            lacking = True
            print(f'{FONTS_IN_ARCHIVE.format(style=WEIGHTS[weight][0])}: no glyph for ' + ', '.join(f'U+{p:04X} {chr(p)}' for p in missing), file=sys.stderr)
    if lacking:
        return 1
    options = subset.Options()
    options.flavor = 'woff2'
    options.layout_features = ['*']
    options.notdef_outline = True
    options.hinting = False
    options.name_IDs = ['*']
    options.name_languages = ['*']
    for weight, font in fonts.items():
        subsetter = subset.Subsetter(options)
        subsetter.populate(unicodes=points)
        subsetter.subset(font)
        rename(font, WEIGHTS[weight][1])
        font.flavor = 'woff2'
        target = ROOT / f'apps/web/src/fonts/plex-mono-symbols-{weight}.woff2'
        font.save(target)
        print(f'{target.relative_to(ROOT)}: {len(points)} code points, {target.stat().st_size} bytes')
    return 0


if __name__ == '__main__':
    sys.exit(main())
