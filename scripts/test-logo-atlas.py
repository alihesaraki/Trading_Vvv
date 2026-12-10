import hashlib
import importlib.util
import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from PIL import Image

spec = importlib.util.spec_from_file_location('builder', Path(__file__).with_name('build-logo-atlas.py'))
builder = importlib.util.module_from_spec(spec)
spec.loader.exec_module(builder)


def verify(folder):
    data = json.loads((folder/'logo-index.json').read_text())
    for s in data['sheets']:
        path = folder/s['file']
        assert hashlib.sha256(path.read_bytes()).hexdigest()[:12] in path.name
        with Image.open(path) as im:
            c, n = data['columns'], s['size']
            assert im.size == (c*n, ((len(data['keys'])+c-1)//c)*n)
    return data


class AtlasTest(unittest.TestCase):
    def test_shipping_files(self):
        verify(builder.ROOT/'assets/images')

    def test_add_and_replace(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            archive = root/'fixture.zip'
            folder = root/'assets/images'
            with zipfile.ZipFile(archive, 'w') as z:
                z.writestr('repo/nested/A.SVG', '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="10"><rect width="40" height="10" fill="red"/></svg>')
            builder.build(archive, root)
            old = set(folder.glob('*.webp'))
            with zipfile.ZipFile(archive, 'a') as z:
                stream = io.BytesIO()
                Image.new('RGBA', (10, 20), 'blue').save(stream, 'PNG')
                z.writestr('repo/B.PNG', stream.getvalue())
                # A sibling raster fallback must not replace the wide SVG.
                z.writestr('repo/nested/A.png', stream.getvalue())
            builder.build(archive, root)
            index = verify(folder)
            self.assertEqual(index['keys'], ['A','B'])
            self.assertTrue(old.isdisjoint(folder.glob('*.webp')))
            for sheet in index['sheets']:
                n = sheet['size']
                with Image.open(folder/sheet['file']) as im:
                    box = im.crop((0,0,n,n)).getchannel('A').getbbox()
                    self.assertEqual((box[2]-box[0],box[3]-box[1]),(n,n//4))


if __name__ == '__main__':
    unittest.main()
