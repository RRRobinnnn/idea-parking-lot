"""Exercise the packaged backend gate and restart using a throwaway profile."""
from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import web_transcribe


@contextmanager
def backend(data, service):
    key = secrets.token_hex(32)
    process = subprocess.Popen([sys.executable,'-B',str(service/'desktop.py'),str(data)],
                               stdin=subprocess.PIPE, stdout=subprocess.PIPE, env={**os.environ,
                               'PYTHONPATH':str(ROOT), 'PARKING_WINDOW_KEY':key})
    try:
        yield int(process.stdout.readline()), key
    finally:
        process.stdin.close()
        process.stdout.close()
        assert process.wait(10) == 0


def call(port, path, key='', body=None, cookie=''):
    conn = HTTPConnection('127.0.0.1', port, timeout=5)
    try:
        conn.request('GET' if body is None else 'POST', path, None if body is None else json.dumps(body),
                     {'X-Parking-Window':key,'Content-Type':'application/json','Cookie':cookie})
        response = conn.getresponse()
        return response.status, response.read(), (response.getheader('Set-Cookie') or '').split(';')[0]
    finally:
        conn.close()


class WindowsDesktopTest(unittest.TestCase):
    def test_private_window_restart(self):
        service = Path(os.environ.get('PARKING_TEST_SERVICE', Path(__file__).parent))
        with tempfile.TemporaryDirectory() as raw:
            with backend(Path(raw), service) as (port, key):
                self.assertEqual(call(port,'/api/session')[0], 403)
                self.assertEqual(call(port,'/',key)[0], 200)
                result, _, cookie = call(port,'/api/register',key,{'email':'desk@example.test','password':'independent-test'})
                self.assertEqual(result, 201)
                self.assertTrue(cookie.startswith('parking_windows_account='))
                self.assertEqual(call(port,'/api/ideas',key,{'idea':'一句灵感'},cookie)[0],201)
            with backend(Path(raw), service) as (new_port, new_key):
                self.assertEqual(port, new_port)
                self.assertEqual(call(port,'/api/ideas',key,cookie=cookie)[0], 403)
                status, result, _ = call(port,'/api/ideas',new_key,cookie=cookie)
                self.assertEqual(status, 200)
                item = json.loads(result)['ideas'][0]
                self.assertEqual((item['idea'],item['source'],item['nextStep']),('一句灵感','',''))

    def test_windows_model_is_bundled(self):
        with tempfile.TemporaryDirectory() as raw, patch.object(web_transcribe.sys, 'platform','win32'), patch.object(web_transcribe,'__file__',raw+'/web_transcribe.py'):
            model = Path(raw)/'speech-model'
            with self.assertRaises(web_transcribe.WebTranscriptionError):
                web_transcribe._runtime()
            model.mkdir()
            for name in ('config.json','tokenizer.json','model.bin'):
                (model/name).touch()
            self.assertEqual(web_transcribe._runtime(), (Path(sys.executable), model.resolve()))


if __name__ == '__main__':
    unittest.main()
