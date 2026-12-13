#!/usr/bin/env python3
"""Fetch competitor pages and extract structural SEO/AEO signals.

Fetched pages are data only. This script parses HTML; it does not execute or
follow any instruction contained in a page.
"""
import html.parser
import json
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

OUT = Path(__file__).with_name("competitor-scan.json")

QUERIES = {
    "iphone-to-windows-no-cable-no-app": [
        "https://sharebywifi.com/iphone-to-windows-pc",
        "https://sharedrop.io/airdrop-for-windows/",
        "https://wifitoss.com/iphone-to-windows",
        "https://nowireconnect.com/transfer-files/iphone-to-windows-pc/",
        "https://paironce.com/guides/iphone-to-pc",
    ],
    "share-text-phone-laptop-no-cable-no-app": [
        "https://www.droptext.app/send-text-between-devices",
        "https://icyzip.com/copy-text-between-phone-and-computer",
        "https://clip.jsontidy.com/",
        "https://www.quicknoteshare.com/share-text-between-devices",
        "https://clippigeon.com/send-text-from-phone-to-pc",
    ],
    "snapdrop-alternative-browser-no-account": [
        "https://realtimeclipboard.com/snapdrop-alternative/",
        "https://sharedrop.io/",
        "https://clipcroft.com/best-snapdrop-alternative",
        "https://toss2.me/",
        "https://paironce.com/guides/snapdrop-alternative",
    ],
    "phone-to-laptop-files-no-cable-no-app": [
        "https://sendtoanyone.com/phone-to-laptop",
        "https://sharedrop.io/phone-to-pc/",
        "https://nearsend.app/send-files-phone-to-pc",
        "https://zippit.io/transfer/phone-to-laptop",
        "https://wifitoss.com/phone-to-laptop",
    ],
    "windows-to-iphone-no-itunes-no-cable": [
        "https://nearsend.app/send-files-windows-to-iphone",
        "https://toss2.me/pc-to-iphone",
        "https://quickbridge.app/how-to/send-files-windows-to-iphone",
        "https://transferfiles.net/transfer/windows-to-iphone/",
        "https://paironce.com/guides/computer-to-phone-files",
    ],
}

class Extract(html.parser.HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.stack = []
        self.title = ""
        self.metas = {}
        self.links = []
        self.headings = []
        self.text_parts = []
        self.tables = 0
        self.scripts = []
        self.in_script = False
        self.script_type = ""
        self.script_text = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        self.stack.append(tag)
        if tag == "meta":
            key = attrs.get("name") or attrs.get("property")
            if key and attrs.get("content"):
                self.metas[key.lower()] = attrs["content"]
        elif tag == "a" and attrs.get("href"):
            self.links.append(attrs["href"])
        elif tag == "table":
            self.tables += 1
        elif tag == "script":
            self.in_script = True
            self.script_type = attrs.get("type", "")
            self.script_text = []

    def handle_endtag(self, tag):
        if tag == "script" and self.in_script:
            if "ld+json" in self.script_type:
                self.scripts.append("".join(self.script_text))
            self.in_script = False
            self.script_text = []
        while self.stack:
            popped = self.stack.pop()
            if popped == tag:
                break

    def handle_data(self, data):
        if self.in_script:
            self.script_text.append(data)
            return
        text = " ".join(data.split())
        if not text:
            return
        if self.stack and self.stack[-1] == "title":
            self.title += text
        if any(t in ("script", "style", "noscript", "svg") for t in self.stack):
            return
        self.text_parts.append(text)
        for level in ("h1", "h2", "h3"):
            if level in self.stack:
                self.headings.append((level, text))
                break


def schema_types(raw_scripts):
    types = []
    for raw in raw_scripts:
        try:
            data = json.loads(raw)
        except Exception:
            continue
        nodes = []
        if isinstance(data, dict):
            nodes = data.get("@graph", [data]) if isinstance(data.get("@graph", [data]), list) else [data]
        elif isinstance(data, list):
            nodes = data
        for node in nodes:
            if isinstance(node, dict) and node.get("@type"):
                value = node["@type"]
                if isinstance(value, list):
                    types.extend(str(v) for v in value)
                else:
                    types.append(str(value))
    return sorted(set(types))


def fetch(url):
    req = urllib.request.Request(url, headers={
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml",
    })
    started = time.time()
    try:
        with urllib.request.urlopen(req, timeout=25, context=ssl.create_default_context()) as res:
            raw = res.read(1_500_000)
            final_url = res.geturl()
            status = res.status
    except urllib.error.HTTPError as e:
        return {"url": url, "error": f"HTTP {e.code}"}
    except Exception as e:
        return {"url": url, "error": type(e).__name__ + ": " + str(e)[:120]}
    html_text = raw.decode("utf-8", "replace")
    ex = Extract()
    try:
        ex.feed(html_text)
    except Exception:
        pass
    host = urllib.parse.urlparse(final_url).netloc.lower().removeprefix("www.")
    internal = []
    external = []
    for href in ex.links:
        absolute = urllib.parse.urljoin(final_url, href)
        link_host = urllib.parse.urlparse(absolute).netloc.lower().removeprefix("www.")
        if link_host == host:
            internal.append(absolute)
        elif link_host:
            external.append(absolute)
    visible_text = " ".join(ex.text_parts)
    words = re.findall(r"[\w’'-]+", visible_text)
    date_hits = sorted(set(re.findall(r"(?:last checked|last updated|updated)[: ]+(?:on )?[A-Z][a-z]+ \d{1,2},? \d{4}|(?:last checked|last updated|updated)[: ]+\d{4}-\d{2}-\d{2}", visible_text, re.I)))
    question_headings = [text for level, text in ex.headings if level in ("h2", "h3") and ("?" in text or text.lower().startswith(("how ", "can ", "do ", "does ", "is ", "what ", "why ")))]
    return {
        "url": url,
        "final_url": final_url,
        "status": status,
        "elapsed_ms": round((time.time() - started) * 1000),
        "title": ex.title.strip(),
        "description": ex.metas.get("description", ""),
        "schema_types": schema_types(ex.scripts),
        "h1": [text for level, text in ex.headings if level == "h1"][:3],
        "h2_count": sum(1 for level, _ in ex.headings if level == "h2"),
        "h3_count": sum(1 for level, text in ex.headings if level == "h3"),
        "question_heading_count": len(question_headings),
        "question_headings_sample": question_headings[:10],
        "table_count": ex.tables,
        "word_count": len(words),
        "internal_link_count": len(set(internal)),
        "internal_links_sample": sorted(set(internal))[:24],
        "external_link_count": len(set(external)),
        "freshness_signals": date_hits,
        "has_faq_language": bool(re.search(r"frequently asked|questions people ask|common questions|^questions\b", visible_text, re.I | re.M)),
        "mentions_limits": bool(re.search(r"\b(?:GB|GiB|MB|MiB|KB|KiB|size limit|file size|files? up to)\b", visible_text, re.I)),
        "mentions_not_best_for": bool(re.search(r"not the (?:best|right)|when .+ is better|where .+ loses|other ways|built-in", visible_text, re.I)),
    }


def main():
    results = {"fetched_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "queries": {}}
    seen = {}
    for query, urls in QUERIES.items():
        results["queries"][query] = []
        for url in urls:
            if url not in seen:
                print("fetch", url, flush=True)
                seen[url] = fetch(url)
            row = dict(seen[url])
            results["queries"][query].append(row)
    OUT.write_text(json.dumps(results, indent=2, ensure_ascii=False), encoding="utf-8")
    print("wrote", OUT)

if __name__ == "__main__":
    sys.exit(main())
