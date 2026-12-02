from html.parser import HTMLParser
from pathlib import Path
import unittest
from urllib.parse import urljoin

from mac.package import offline_html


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
