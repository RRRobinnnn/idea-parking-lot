"""Prepare the public site from named source files. Run from any working directory."""

import base64
import json
import mimetypes
from pathlib import Path
import shutil
import sqlite3


ROOT = Path(__file__).resolve().parents[1]
SITE = ROOT / "build" / "site"
PUBLIC_FILES = ("index.html", "style.css", "app.js", "controls.css", "controls.js", "features.js", "docx.js", "docx-LICENSE.txt",
                "garage.css", "garage.js", "connections.js", "compact.webp", "coupe.webp", "deck.webp", "fleet.webp",
                "icon.svg", "qr.js", "QR-LICENSE.txt", "manifest.webmanifest", "sw.js",
                "notebook.js", "notebook.css", "notebook-tools.js")


def prepare():
    dist = SITE / "dist"
    (dist / "server").mkdir(parents=True, exist_ok=True)
    (dist / ".openai").mkdir(exist_ok=True)
    metadata = SITE / ".openai" / "hosting.json"
    assert json.loads(metadata.read_text())["d1"] == "DB"
    shutil.copyfile(metadata, dist / ".openai" / "hosting.json")
    worker = (ROOT / "cloud" / "worker.js").read_text()
    fallback = "return env.ASSETS.fetch(request);"
    if worker.count(fallback) != 1:
        raise ValueError("Static serving contract changed")
    assets = {}
    for name in PUBLIC_FILES:
        asset = ROOT / "public" / name
        if name.endswith(".webp"):
            assets["/" + name] = ["image/webp", base64.b64encode(asset.read_bytes()).decode("ascii"), True]
            continue
        content = asset.read_text(encoding="utf-8")
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        assets["/" + name] = [mime + "; charset=utf-8", content]
    static_handler = """
const parkingAssets = new Map(Object.entries(ASSETS_JSON));
function parkingStatic(request) {
  const path = new URL(request.url).pathname;
  const item = parkingAssets.get(path === "/" ? "/index.html" : path);
  if (!item || !["GET", "HEAD"].includes(request.method)) return new Response("Not found", {status:404});
  const body = request.method === "HEAD" ? null : item[2]
    ? Uint8Array.from(atob(item[1]), c => c.charCodeAt(0)) : item[1];
  return new Response(body, {headers:{
    "Content-Type":item[0], "Cache-Control":"no-cache", "X-Content-Type-Options":"nosniff",
    "Referrer-Policy":"no-referrer", "X-Frame-Options":"DENY",
    "Content-Security-Policy":"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
  }});
}
"""
    (dist / "server" / "index.js").write_text(
        static_handler.replace("ASSETS_JSON", json.dumps(assets, ensure_ascii=False)) +
        worker.replace(fallback, "return parkingStatic(request);"))
    schema = (ROOT / "cloud" / "schema.sql").read_text()
    trash = ROOT / "cloud/migrations/0001_trash.sql"
    with sqlite3.connect(":memory:") as db:
        db.executescript(schema)
        db.executescript(trash.read_text(encoding="utf-8"))
    migrations = SITE / "drizzle"
    (migrations / "meta").mkdir(parents=True, exist_ok=True)
    statements = [s.strip() + ";" for s in schema.split(";") if s.strip()]
    (migrations / "0000_parking.sql").write_text("\n--> statement-breakpoint\n".join(statements) + "\n")
    shutil.copyfile(trash, migrations / trash.name)
    journal = {"version": "7", "dialect": "sqlite", "entries": [
        {"idx": 0, "version": "6", "when": 1796169600000, "tag": "0000_parking", "breakpoints": True},
        {"idx": 1, "version": "6", "when": 1796169600001, "tag": trash.stem, "breakpoints": True}]}
    (migrations / "meta" / "_journal.json").write_text(json.dumps(journal) + "\n")
    print(f"Prepared {len(assets)} public assets, one Worker and two schema migrations.")


if __name__ == "__main__":
    prepare()
