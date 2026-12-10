"""Update a running source installation. Run once from cron, or use --watch."""
import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
REV = ROOT / 'scripts/logo-source.rev'
REPO = 'alihesaraki/binance-icons'


def sync(force=False):
    req = Request(f'https://api.github.com/repos/{REPO}/commits/HEAD', headers={'User-Agent': 'watchlist-logo-sync'})
    with urlopen(req, timeout=30) as response:
        sha = json.load(response)['sha']
    if not re.fullmatch('[0-9a-f]{40}', sha):
        raise ValueError('Invalid upstream revision')
    if not force and REV.exists() and REV.read_text().strip() == sha:
        return
    with tempfile.TemporaryDirectory() as tmp:
        archive = Path(tmp) / 'icons.zip'
        with urlopen(f'https://codeload.github.com/{REPO}/zip/{sha}', timeout=90) as src, archive.open('wb') as dest:
            shutil.copyfileobj(src, dest)
        subprocess.run([sys.executable, str(ROOT/'scripts/build-logo-atlas.py'), str(archive)], check=True)
    tmp = REV.with_suffix('.tmp')
    tmp.write_text(sha+'\n'); tmp.replace(REV)
    print(f'Updated logo index to {sha}', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--watch', action='store_true', help='keep checking every six hours')
    parser.add_argument('--force', action='store_true', help='rebuild even if the revision is unchanged')
    opts = parser.parse_args()
    while True:
        try:
            sync(opts.force)
        except Exception as exc:
            if not opts.watch:
                raise
            print(f'Logo sync failed: {exc}', file=sys.stderr, flush=True)
        if not opts.watch:
            break
        opts.force = False
        time.sleep(6*3600)
