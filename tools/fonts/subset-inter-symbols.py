#!/usr/bin/env python3
"""Makes apps/web/src/fonts/inter-symbols-{400,500,600}.woff2: the symbols in apps/web/src/fonts/inter-symbols.txt, which the
packaged Inter latin and latin-ext subsets leave out, cut from the same Inter.

Source of the committed files:
  - Inter 4.1 (font version 4.001), the release archive Inter-4.1.zip from https://github.com/rsms/inter/releases/tag/v4.1,
    33,707,794 bytes, sha256 9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e (the release publishes no
    checksum or signature of its own). SIL Open Font License 1.1, no Reserved Font Name.
  - InterVariable.ttf from that archive, instanced at wght 400, 500 and 600 and opsz 14. These instances have the same
    advance widths as the packaged @fontsource/inter 5.3.0 latin files (also font version 4.001), glyph for glyph.
  - fontTools 4.60.2 with brotli 1.2.1, installed by hand in a throwaway virtual environment, not a repository dependency:
      python3 -m venv <venv> && <venv>/bin/pip install fonttools==4.60.2 brotli==1.2.1

Usage, from the repository root, with the archive kept outside the repository:
  <venv>/bin/python -I tools/fonts/subset-inter-symbols.py --archive <folder>/Inter-4.1.zip

It refuses an archive of another size or checksum, and fails, naming them, when the font lacks any code point of the list, so
a symbol Inter does not have is never listed as served from these files.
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
from fontTools.varLib import instancer

ROOT = pathlib.Path(__file__).resolve().parents[2]
LIST = ROOT / 'apps/web/src/fonts/inter-symbols.txt'
OUT = ROOT / 'apps/web/src/fonts'
ARCHIVE_SIZE = 33_707_794
ARCHIVE_SHA256 = '9883fdd4a49d4fb66bd8177ba6625ef9a64aa45899767dde3d36aa425756b11e'
FONT_IN_ARCHIVE = 'InterVariable.ttf'
WEIGHTS = (400, 500, 600)
OPTICAL_SIZE = 14


def code_points() -> list[int]:
    points = []
    for line in LIST.read_text(encoding='utf-8').splitlines():
        entry = line.split('#', 1)[0].strip()
        if entry:
            points.append(int(entry.removeprefix('U+'), 16))
    return sorted(set(points))


def font_bytes(archive: pathlib.Path) -> bytes:
    data = archive.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if len(data) != ARCHIVE_SIZE or digest != ARCHIVE_SHA256:
        raise SystemExit(f'{archive}: {len(data)} bytes, sha256 {digest}; expected {ARCHIVE_SIZE} bytes, sha256 {ARCHIVE_SHA256}')
    with zipfile.ZipFile(io.BytesIO(data)) as release:
        return release.read(FONT_IN_ARCHIVE)


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--archive', required=True, type=pathlib.Path, help='Inter-4.1.zip from the release')
    source = font_bytes(parser.parse_args().archive)
    points = code_points()
    cmap = TTFont(io.BytesIO(source)).getBestCmap()
    missing = [p for p in points if p not in cmap]
    if missing:
        print(f'{FONT_IN_ARCHIVE}: no glyph for ' + ', '.join(f'U+{p:04X} {chr(p)}' for p in missing), file=sys.stderr)
        return 1
    for weight in WEIGHTS:
        font = TTFont(io.BytesIO(source), recalcTimestamp=False)
        font = instancer.instantiateVariableFont(font, {'wght': weight, 'opsz': OPTICAL_SIZE}, updateFontNames=True)
        options = subset.Options()
        options.flavor = 'woff2'
        options.layout_features = ['*']
        options.notdef_outline = True
        options.hinting = False
        subsetter = subset.Subsetter(options)
        subsetter.populate(unicodes=points)
        subsetter.subset(font)
        target = OUT / f'inter-symbols-{weight}.woff2'
        font.flavor = 'woff2'
        font.save(target)
        print(f'{target.relative_to(ROOT)}: {len(points)} code points, {target.stat().st_size} bytes')
    return 0


if __name__ == '__main__':
    sys.exit(main())
