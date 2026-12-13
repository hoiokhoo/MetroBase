#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Assemble the single-file «متروبَس» app (MetroBase).

shell + css + js parts + embedded data + base64 fonts + brand assets,
str.replace (no regex), `</` escaped inside the script, then post-build checks:
no leftover placeholders, valid JSON payload, no third-party client secrets or
login flows, and a JS syntax check of the concatenated bundle."""
import base64
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent          # repo root
APP = ROOT / "src"
FONTS = ROOT / "scripts/vendor/fonts"
DATA = ROOT / "data/app_data.json"
BRAND = ROOT / "app/brand"
KIT = ROOT / "app/brand/kit"
OUT = ROOT / "app/tehran-router.html"
DOWNLOAD = ROOT / "public/tehran-router.html"

# order matters: every part may call functions of earlier parts at load time;
# main.js runs init() at the end of the bundle.
PARTS = [
    "core.js", "router.js", "lines.js", "favorites.js", "livefare.js",
    "simulate.js", "live.js", "basemap.js", "icons.js", "eta.js", "map.js",
    "news.js", "main.js",
]
PLACEHOLDERS = ("{{FONTS}}", "{{CSS}}", "{{DATA}}", "{{APPJS}}",
                "{{FAVICON}}", "{{ICON180}}", "{{BRAND_ICON}}", "{{BRAND_WORDMARK}}")

# must never reach the deliverable (third-party app credentials / phone-number login)
FORBIDDEN = [
    r"clientSecret", r"client_secret", r"clientId", r"client_id",
    r"snapp\.ir", r"api\.snapp", r"snappExpress", r"\botp\b", r"smsCode", r"phoneNumber",
    r"password-grant", r"refresh_token",
]
# what the app is allowed to talk to
ALLOWED_HOSTS = [
    "irantracking.com",       # live ETA (third-party, unofficial)
    "api.tapsi.cab",          # optional live price with the user's own token
    "app.tapsi.cab", "app.snapp.taxi",   # hand-off links only
    "basemaps.cartocdn.com", "cartocdn.com",              # map tiles
    "raw.githubusercontent.com",   # remote news + tariff status file
    "www.yjc.ir", "jamejamonline.ir",   # news article links (default items, click-through only)
    "www.w3.org",             # XML namespace identifiers only (no request is made)
]


def b64(p):
    return base64.b64encode(Path(p).read_bytes()).decode()


def brand_icon():
    svg = (BRAND / "icon.svg").read_text(encoding="utf-8").strip()
    return svg.replace("<svg ", '<svg class="brand-icon" role="img" aria-label="متروبَس" ', 1)


def brand_wordmark():
    svg = (BRAND / "wordmark.svg").read_text(encoding="utf-8").strip()
    svg = re.sub(r'\s(width|height)="[^"]*"', "", svg, count=2)
    return svg.replace("<svg ", '<svg class="brand-wordmark" role="img" aria-label="متروبَس" ', 1)


def main():
    shell = (APP / "shell.html").read_text(encoding="utf-8")
    css = (APP / "app.css").read_text(encoding="utf-8")
    appjs = "\n".join(
        f"\n/* ===================== {p} ===================== */\n" + (APP / p).read_text(encoding="utf-8")
        for p in PARTS)

    fonts = f"""<style>
@font-face {{font-family:Vazirmatn;font-weight:400;font-display:swap;
  src:url(data:font/woff2;base64,{b64(FONTS / 'Vazirmatn-Regular.woff2')}) format('woff2');}}
@font-face {{font-family:Vazirmatn;font-weight:700;font-display:swap;
  src:url(data:font/woff2;base64,{b64(FONTS / 'Vazirmatn-Bold.woff2')}) format('woff2');}}
@font-face {{font-family:Vazirmatn;font-weight:800;font-display:swap;
  src:url(data:font/woff2;base64,{b64(FONTS / 'Vazirmatn-Bold.woff2')}) format('woff2');}}
</style>"""

    # data payload: escape solidus in </ sequences so a literal </script can never appear
    raw_data = DATA.read_text(encoding="utf-8")
    json.loads(raw_data)                                   # payload must be valid JSON
    data_txt = raw_data.replace("</", "<\\/")
    appjs = appjs.replace("</script", "<\\/script")

    favicon = quote((BRAND / "favicon.svg").read_text(encoding="utf-8").strip(), safe="")
    icon180 = b64(KIT / "metrobas-icon-180.png")

    html = (shell
            .replace("{{FONTS}}", fonts)
            .replace("{{CSS}}", css)
            .replace("{{FAVICON}}", favicon)
            .replace("{{ICON180}}", icon180)
            .replace("{{BRAND_ICON}}", brand_icon())
            .replace("{{BRAND_WORDMARK}}", brand_wordmark())
            .replace("{{DATA}}", data_txt)
            .replace("{{APPJS}}", appjs))

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(html, encoding="utf-8")
    print(f"written: {OUT}  {OUT.stat().st_size/1024:.0f} KB")

    # ---- checks ----
    problems = []
    for ph in PLACEHOLDERS:
        if ph in html:
            problems.append(f"placeholder left: {ph}")
    # secrets / login flow: checked on the source text (the final file also holds base64 fonts)
    for word in FORBIDDEN:
        if re.search(word, appjs + css + shell, flags=re.I):
            problems.append(f"forbidden pattern present: {word}")
    for host in re.findall(r"https?://([a-z0-9.-]+)", html, flags=re.I):
        if not any(host == h or host.endswith("." + h) for h in ALLOWED_HOSTS):
            problems.append(f"unexpected external host: {host}")
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as tmp:
        tmp.write(appjs)
        js_path = tmp.name
    syntax = subprocess.run(["node", "--check", js_path], capture_output=True, text=True)
    Path(js_path).unlink()
    if syntax.returncode != 0:
        problems.append("JS syntax error:\n" + (syntax.stderr or "")[:2000])

    emoji = sorted({m for m in re.findall(
        "[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\uFE0F]", appjs)})
    if emoji:
        problems.append(f"emoji in app code: {emoji[:12]}")

    if problems:
        print("BUILD CHECKS FAILED:")
        for p in problems:
            print("  -", p)
        sys.exit(1)

    DOWNLOAD.parent.mkdir(parents=True, exist_ok=True)
    DOWNLOAD.write_text(html, encoding="utf-8")
    hosts = sorted(set(re.findall(r"https?://([a-z0-9.-]+)", html, flags=re.I)))
    print("checks OK: placeholders, secrets, hosts, JS syntax, no emoji")
    print("external hosts in file:", ", ".join(hosts))
    print("delivered:", DOWNLOAD, f"{DOWNLOAD.stat().st_size/1024:.0f} KB")


if __name__ == "__main__":
    main()
