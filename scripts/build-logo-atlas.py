"""Build same-origin sheets from a commit archive. No source images are vendored."""
import hashlib
import io
import json
import re
import sys
import zipfile
from pathlib import Path, PurePosixPath

import cairosvg
from PIL import Image, ImageOps

ROOT = Path(__file__).resolve().parents[1]
COLS, BASE, SCALES = 32, 20, (1, 2, 3)
SKIP = {'download', 'logo', 'MRVL-72f5', 'MSTR-d6e4'}


def build(archive, root=ROOT):
    folder = root / 'assets/images'
    folder.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as repo:
        sources, paths = {}, {}
        for name in sorted(repo.namelist()):
            p = PurePosixPath(name)
            if p.suffix.lower() not in {'.svg', '.png'} or p.stem in SKIP or any(part.startswith('.') for part in p.parts):
                continue
            previous = paths.get(p.stem)
            if previous is not None:
                if previous.parent != p.parent or previous.suffix.lower() == p.suffix.lower():
                    raise ValueError(f'Ambiguous ticker {p.stem}: {name}')
                if previous.suffix.lower() == '.svg':
                    continue
            paths[p.stem] = p
        for p in paths.values():
            data = repo.read(str(p))
            if p.suffix.lower() == '.svg' or (data.lstrip().startswith(b'<') and b'<svg' in data[:2048]):
                data = cairosvg.svg2png(bytestring=data, scale=max(SCALES))
            with Image.open(io.BytesIO(data)) as im:
                sources[p.stem] = im.convert('RGBA')
    if not sources:
        raise ValueError('Empty archive; preserving existing atlas')
    keys = sorted(sources)
    manifest = dict(columns=COLS, keys=keys, sheets=[])
    keep = set()
    for scale in SCALES:
        size = BASE * scale
        sheet = Image.new('RGBA', (COLS * size, ((len(keys)+COLS-1)//COLS)*size))
        for i, key in enumerate(keys):
            tile = ImageOps.contain(sources[key], (size, size), method=Image.Resampling.LANCZOS)
            sheet.paste(tile, (i%COLS*size+(size-tile.width)//2, i//COLS*size+(size-tile.height)//2))
        buf = io.BytesIO()
        sheet.save(buf, 'WEBP', quality=72, method=6)
        data = buf.getvalue()
        name = 'coin-logos-'+hashlib.sha256(data).hexdigest()[:12]+'.webp'
        dest = folder/name
        if not dest.exists() or dest.read_bytes() != data:
            tmp = dest.with_suffix('.tmp')
            tmp.write_bytes(data)
            tmp.replace(dest)
        manifest['sheets'].append(dict(size=size, file=name))
        keep.add(name)
    path = folder/'logo-index.json'
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':'))+'\n', encoding='utf-8')
    tmp.replace(path)
    for path in folder.glob('coin-logos-*.webp'):
        if re.fullmatch(r'coin-logos-[0-9a-f]{12}\.webp', path.name) and path.name not in keep:
            path.unlink()


if __name__ == '__main__':
    build(sys.argv[1])
