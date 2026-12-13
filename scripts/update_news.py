#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Daily transit news update for MetroBase.

Fetches RSS feeds from Iranian news agencies, filters for Tehran public
transport keywords, updates public/status.json, and (optionally) sends a
Bale notification for new items.

Run:  python3 scripts/update_news.py
Env:  BALE_BOT_TOKEN, BALE_CHAT_ID   (optional — set as GitHub secrets)
"""
import json
import os
import re
import sys
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATUS_FILE = ROOT / "public" / "status.json"

# ---- keyword filters (Tehran public transport) ----
MUST_HAVE = [
    r"مترو", r"اتوبوس", r"تندرو", r"BRT", r"حمل\s*و\s*نقل\s*عمومی",
    r"قطار\s*شهری", r"ایستگاه",
]
FARE_KEYWORDS = [
    r"کرایه", r"نرخ", r"رایگان", r"بلیت", r"تعرفه", r"قیمت",
    r"پولی", r"مجانی", r"اشتراک",
]
LINE_KEYWORDS = [
    r"خط\s*جدید", r"راه\s*اندازی", r"افتتاح", r"بهره\s*برداری",
    r"خارج\s*از\s*خدمت", r"تعطیلی", r"توقف",
]

RSS_FEEDS = [
    ("ایسنا", "https://www.isna.ir/rss"),
    ("ایرنا", "https://www.irna.ir/rss"),
    ("مهر", "https://www.mehrnews.com/rss"),
    ("خبرگزاری دانشجو", "https://www.isna.ir/rss/whole"),
]

TEHRAN = r"تهران|شورای\s*شهر|شهرداری"


def fetch_url(url, timeout=15):
    try:
        req = urllib.request.Request(url, headers={
            "User-Agent": "Mozilla/5.0 (MetroBase news bot)"
        })
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except Exception:
        return None


def parse_rss(data, source_name):
    """Parse RSS XML and return list of items with title, link, date."""
    items = []
    if not data:
        return items
    try:
        root = ET.fromstring(data)
    except ET.ParseError:
        return items
    # RSS 2.0
    for item in root.iter("item"):
        title = (item.findtext("title") or "").strip()
        link = (item.findtext("link") or "").strip()
        pub = (item.findtext("pubDate") or "").strip()
        desc = (item.findtext("description") or "").strip()
        if title and link:
            items.append({
                "source": source_name, "title": title, "link": link,
                "pubDate": pub, "desc": desc,
            })
    # Atom
    for entry in root.iter("{http://www.w3.org/2005/Atom}entry"):
        title = (entry.findtext("{http://www.w3.org/2005/Atom}title") or "").strip()
        link_el = entry.find("{http://www.w3.org/2005/Atom}link")
        link = (link_el.get("href") if link_el is not None else "") or ""
        pub = (entry.findtext("{http://www.w3.org/2005/Atom}published") or "").strip()
        if title and link:
            items.append({
                "source": source_name, "title": title, "link": link,
                "pubDate": pub, "desc": "",
            })
    return items


def is_transit_news(title):
    """Check if a headline is about Tehran public transport."""
    # must mention Tehran or its council
    if not re.search(TEHRAN, title):
        return False
    # must mention a transit mode
    has_mode = any(re.search(k, title) for k in MUST_HAVE)
    return has_mode


def classify_news(title):
    """Classify a news item for the app's news type system."""
    if any(re.search(k, title) for k in FARE_KEYWORDS):
        return "tariff"
    if any(re.search(k, title) for k in LINE_KEYWORDS):
        return "line"
    return "service"


def gregorian_to_jalali(gy, gm, gd):
    """Gregorian → Jalali date conversion."""
    g_d_m = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334]
    gy2 = gy - 1600
    gm2 = gm - 1
    gd2 = gd - 1
    g_day_no = 365 * gy2 + (gy2 + 3) // 4 - (gy2 + 99) // 100 + (gy2 + 399) // 400
    g_day_no += g_d_m[gm2] + gd2
    if gm2 > 1 and ((gy % 4 == 0 and gy % 100 != 0) or gy % 400 == 0):
        g_day_no += 1
    j_day_no = g_day_no - 79
    j_np = j_day_no // 12053
    j_day_no %= 12053
    jy = 979 + 33 * j_np + 4 * (j_day_no // 1461)
    j_day_no %= 1461
    if j_day_no >= 366:
        jy += (j_day_no - 1) // 365
        j_day_no = (j_day_no - 1) % 365
    if j_day_no < 186:
        jm = 1 + j_day_no // 31
        jd = 1 + j_day_no % 31
    else:
        jm = 7 + (j_day_no - 186) // 30
        jd = 1 + (j_day_no - 186) % 30
    return jy, jm, jd


def date_str():
    now = datetime.now(timezone.utc)
    jy, jm, jd = gregorian_to_jalali(now.year, now.month, now.day)
    return f"{jy}-{jm:02d}-{jd:02d}"


def send_bale(token, chat_id, text):
    """Send a message via Bale bot API."""
    if not token or not chat_id:
        print("  [bale] token or chat_id missing — skipping")
        return False
    url = f"https://tapi.bale.ai/bot{token}/sendMessage"
    data = json.dumps({"chat_id": chat_id, "text": text, "parse_mode": "HTML"}).encode()
    req = urllib.request.Request(url, data=data, headers={
        "Content-Type": "application/json",
        "User-Agent": "MetroBase/1.0",
    })
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            result = json.loads(resp.read())
            print(f"  [bale] sent: ok={result.get('ok')}")
            return result.get("ok", False)
    except Exception as e:
        print(f"  [bale] error: {e}")
        return False


def main():
    print("=== MetroBase daily news update ===")
    status = json.loads(STATUS_FILE.read_text(encoding="utf-8")) if STATUS_FILE.exists() else {}
    existing_ids = {n["id"] for n in status.get("news", [])}

    # keep the tariff block unchanged
    tariff = status.get("tariff", {"free": True, "note": "", "source": ""})

    # fetch all feeds
    all_items = []
    for name, url in RSS_FEEDS:
        print(f"  fetching {name}...")
        data = fetch_url(url)
        if data:
            items = parse_rss(data, name)
            print(f"    {len(items)} items")
            all_items.extend(items)
        else:
            print(f"    failed")

    # filter for Tehran transit
    transit_items = [it for it in all_items if is_transit_news(it["title"])]
    print(f"  transit-related: {len(transit_items)}")

    # build news entries (keep existing + add new)
    news = list(status.get("news", []))
    fresh = []
    for it in transit_items[:10]:
        # create a stable ID from the link
        nid = "n-" + re.sub(r"[^a-zA-Z0-9]", "", it["link"][-40:])[:20]
        if nid in existing_ids:
            continue
        news_type = classify_news(it["title"])
        entry = {
            "id": nid,
            "date": date_str(),
            "type": news_type,
            "title": it["title"],
            "body": (it.get("desc") or "")[:200],
            "url": it["link"],
        }
        news.insert(0, entry)  # newest first
        fresh.append(entry)

    # keep at most 20 items
    news = news[:20]

    # bump version
    version = status.get("version", 1) + (1 if fresh else 0)

    out = {
        "version": version,
        "generated": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "tariff": tariff,
        "news": news,
    }
    STATUS_FILE.write_text(json.dumps(out, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"  wrote {STATUS_FILE} (version {version}, {len(fresh)} new items)")

    # Bale notification for new items
    if fresh:
        token = os.environ.get("BALE_BOT_TOKEN", "")
        chat_id = os.environ.get("BALE_CHAT_ID", "")
        if token and chat_id:
            lines = ["🚌 <b>اخبار حمل‌ونقل تهران — متروبَس</b>\n"]
            for n in fresh[:3]:
                lines.append(f"▪️ <b>{n['title']}</b>")
                if n.get("url"):
                    lines.append(f"   {n['url']}")
                lines.append("")
            lines.append("برنامه: متروبَس (MetroBase)")
            lines.append("github.com/hoiokhoo/MetroBase")
            send_bale(token, chat_id, "\n".join(lines))
    else:
        print("  no new items — no notification sent")

    return 0


if __name__ == "__main__":
    sys.exit(main())
