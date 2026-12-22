"""Cache fixtures independent of regional GIS data."""
import http.client
import threading
import json
from pathlib import Path
import struct
import tempfile
import unittest
from unittest.mock import patch

import serve
import viewer_packs


class ViewerPacksTest(unittest.TestCase):
    def test_partition_keeps_ids_and_relative_centres(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            forest = root / 'forest.bin'
            seeds = [struct.pack('<ff16x', x, 1) for x in (-1, 0, -4000, 16000)]
            forest.write_bytes(struct.pack('<4sI', b'TRE2', 4) + b''.join(seeds))
            # The canopy's UTM indices are absolute but vertices use local metres.
            cell = struct.pack('<ii5fII', 5, 1639, -10, 10, 0, 1, 2, 3, 1) + bytes(44)
            canopy = struct.pack('<4sII', b'CANO', 2, 1) + cell
            (root / 'canopy.bin').write_bytes(canopy)
            index = root / viewer_packs.prepare(root)
            manifest = json.loads(index.read_text())
            self.assertEqual(manifest['cells'], [[-1, 0], [0, 0], [4, 0]])
            self.assertEqual(manifest['canopy'], ['-1_0'])
            self.assertEqual((index.parent / 'canopy_-1_0.bin').read_bytes(), canopy)
            pack = (index.parent / 'trees_-1_0.bin').read_bytes()
            self.assertEqual(pack[8:-8], seeds[0] + seeds[2])
            self.assertEqual(struct.unpack('<II', pack[-8:]), (0, 2))
            self.assertEqual(root / viewer_packs.prepare(root), index)
            forest.write_bytes(struct.pack('<4sI', b'TRE2', 1) + seeds[1])
            self.assertNotEqual(root / viewer_packs.prepare(root), index)

    def test_bad_source_cannot_publish_partial_cache(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'forest.bin').write_bytes(struct.pack('<4sI', b'TRE2', 3))
            (root / 'canopy.bin').write_bytes(b'')
            with self.assertRaises(ValueError):
                viewer_packs.prepare(root)
            self.assertFalse(viewer_packs.index_path(root).exists())


    def test_http_connection_reuse_and_manifest(self):
        class Handler(serve.ViewerHandler):
            forest_index = 'packs/index.json'

            def log_message(self, *args):
                pass

        with serve._ThreadingHTTPServer(('127.0.0.1', 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            client = http.client.HTTPConnection(*server.server_address, timeout=3)
            try:
                client.request('GET', '/tiles/meta.json')
                first = client.getresponse()
                self.assertEqual(first.version, 11)
                self.assertEqual(first.getheader('Cache-Control'), 'no-cache')
                self.assertEqual(first.getheader('X-Forest-Index'), Handler.forest_index)
                self.assertIn('tileSize', json.loads(first.read()))
                connection = client.sock
                self.assertIsNotNone(connection)
                client.request('GET', '/tiles/meta.json', headers={
                    'If-Modified-Since': first.getheader('Last-Modified'),
                })
                second = client.getresponse()
                self.assertEqual(second.status, 304)
                self.assertEqual(second.getheader('Cache-Control'), 'no-cache')
                self.assertEqual(second.read(), b'')
                self.assertIs(client.sock, connection)
                with tempfile.TemporaryDirectory() as tmp, patch.object(serve, 'ROOT', Path(tmp)):
                    lake = Path(tmp) / 'lake-tiles'
                    lake.mkdir()
                    for expected in (None, 'lake-tiles/index.json'):
                        if expected:
                            (lake / 'index.json').write_text('{}')
                        client.request('HEAD', '/tiles/meta.json')
                        response = client.getresponse()
                        self.assertEqual(response.getheader('X-Lake-Index'), expected)
                        response.read()
                for path, policy in [('/viewer.html', 'no-cache'),
                                     ('/src/client/init.js?rev=1', 'no-cache'),
                                     ('/src/client/workers/road-terrain-worker.js', 'no-cache'),
                                     ('/e39.bin', None)]:
                    client.request('HEAD', path)
                    response = client.getresponse()
                    self.assertEqual(response.status, 200)
                    self.assertEqual(response.getheader('Cache-Control'), policy)
                    response.read()
            finally:
                client.close()
                server.shutdown()
                thread.join(3)
