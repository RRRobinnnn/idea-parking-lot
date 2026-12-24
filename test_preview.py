import base64
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import unittest
from urllib.parse import urljoin

from cloud.package_site import PUBLIC_FILES
from mac.package import offline_html
from windows.build import PUBLIC


class PageAssets(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.urls = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        key = {"link": "href", "script": "src", "img": "src"}.get(tag)
        url = dict(attrs).get(key)
        if url:
            self.urls.append(url)


class PreviewTest(unittest.TestCase):
    def test_assets_resolve_on_disk_and_are_embedded_in_mac_fallback(self):
        public = Path(__file__).resolve().parent / "public"
        page = public / "index.html"
        assets = PageAssets(page.read_text(encoding="utf-8")).urls
        self.assertTrue(assets)
        for url in assets:
            self.assertEqual(urljoin(page.as_uri(), url), (public / Path(url).name).as_uri())
            self.assertTrue((public / Path(url).name).is_file())
        bundled = PageAssets(offline_html(public)).urls
        self.assertGreaterEqual(len(bundled), len(assets))
        self.assertTrue(all(url.startswith("data:") for url in bundled))
        styles = "\n".join(base64.b64decode(url.split(",",1)[1]).decode()
                             for url in bundled if url.startswith("data:text/css;"))
        self.assertNotIn('url("./', styles)
        self.assertIn("data:image/webp;base64,", styles)

    def test_each_target_contains_the_same_offline_interface(self):
        public = Path(__file__).resolve().parent / "public"
        page = (public / "index.html").read_text(encoding="utf-8")
        self.assertNotIn("try-demo", page)
        self.assertNotIn("/api/preview", (public / "app.js").read_text(encoding="utf-8"))
        required = {Path(url).name for url in PageAssets(page).urls}
        for css in public.glob("*.css"):
            required.update(re.findall(r'url\("\./([\w.-]+)"\)', css.read_text(encoding="utf-8")))
        shell = (public / "sw.js").read_text(encoding="utf-8")
        cached = {path[1:] for path in json.loads(re.search(r"const assets = (\[.*?\]);",shell,re.S)[1]) if path != "/"}
        self.assertFalse(required-cached)
        self.assertFalse(cached-set(PUBLIC_FILES))
        self.assertFalse(cached-set(PUBLIC))
        for path in cached:
            self.assertTrue((public / path).is_file(),path)
