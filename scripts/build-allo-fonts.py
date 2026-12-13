"""Create the web cuts from the licensed original; no network required.

Optional authoring tool: python3 -m pip install 'fonttools[woff]'
Run: python3 scripts/build-allo-fonts.py
The app/build uses the committed WOFF2s, not Python.
"""
import hashlib
import json
import re
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

FONTS = Path(__file__).resolve().parents[1] / "public" / "fonts"
SOURCE = FONTS / "AlloVariable.woff2"

# The interface never uses rounded letters. Bake that axis out, keeping the
# complete character set, optical sizes 9–32 and weights 100–900 intact for
# the fallback face.
source = TTFont(SOURCE, recalcTimestamp=False)
characters = set(source.getBestCmap())
text = instantiateVariableFont(source, {"ROND": 0}, inplace=True)
assert set(text.getBestCmap()) == characters, "Text coverage changed"
assert {axis.axisTag for axis in text["fvar"].axes} == {"opsz", "wght"}
text.flavor = "woff2"
text.save(FONTS / "allo-crisp.woff2")

def contiguous_ranges(codepoints: set[int] | list[int]) -> list[list[int]]:
    cps = sorted(set(codepoints))
    if not cps:
        return []
    ranges = []
    start = previous = cps[0]
    for cp in cps[1:]:
        if cp != previous + 1:
            ranges.append([start, previous])
            start = cp
        previous = cp
    ranges.append([start, previous])
    return ranges


UNICODE_ESCAPE = re.compile(r"\\u\{([0-9a-fA-F]+)\}|\\u([0-9a-fA-F]{4})")
SCAN_PATTERNS = (
    "src/**/*.ts",
    "src/**/*.tsx",
    "src/**/*.css",
    "index.html",
    "public/**/*.html",
    # Public route shells are generated from this script after the Vite build;
    # they share typography.css before React ever runs.
    "scripts/seo-routes.mjs",
)


def decode_unicode_escapes(text: str) -> str:
    def replace(match: re.Match[str]) -> str:
        digits = match.group(1) or match.group(2)
        return chr(int(digits, 16))

    return UNICODE_ESCAPE.sub(replace, text)


def interface_codepoints() -> list[int]:
    """Glyphs the product itself can paint, not a guess at Latin coverage.

    Static copy is the critical-path contract. User-authored text can always
    contain more; the separate full-Allo family in the font stack picks those
    glyphs up lazily, so an omission here costs bytes on demand, never a glyph.
    Scanning source (including every locale dictionary) keeps this automatic
    when copy changes; the verifier independently fails if static copy escapes
    the generated core.
    """
    root = FONTS.parents[1]
    codepoints = set(range(0x20, 0x7F))
    for pattern in SCAN_PATTERNS:
        for path in root.glob(pattern):
            if not path.is_file():
                continue
            text = decode_unicode_escapes(path.read_text(encoding="utf-8", errors="ignore"))
            for ch in text:
                cp = ord(ch)
                if cp >= 0x80 and not 0xD800 <= cp <= 0xDFFF:
                    codepoints.add(cp)
    return sorted(codepoints)


# Preloaded core: exactly the interface glyph set above. Full Allo remains one
# family fallback away for user text outside this cut, so no glyph is removed
# from the product; it simply is not forced into the critical first download.
# Scanning source also sees emoji and scripts Allo never drew. Those already
# use system fallback in the full font too, so they are not subset input.
core_codepoints = sorted(set(interface_codepoints()) & characters)
core = TTFont(SOURCE, recalcTimestamp=False)
options = subset.Options()
options.name_IDs = ["*"]
options.name_legacy = True
options.name_languages = ["*"]
# The default subsetter silently drops interface-required typography (ss02,
# case, tabular numbers and slashed zero). Keep the features the design system
# actually invokes and nothing more; calt is explicitly disabled in the CSS.
options.layout_features = ["kern", "liga", "ccmp", "case", "ss02", "tnum", "zero", "mark", "mkmk"]
core_cutter = subset.Subsetter(options=options)
core_cutter.populate(unicodes=core_codepoints)
core_cutter.subset(core)
# Subset before instancing: fontTools can otherwise lose the zero-width-space
# glyph while rewriting variable-font tables. Partial instancing does not
# redraw weights inside 400–700; it only stops paying for unused extremes.
core = instantiateVariableFont(core, {"ROND": 0, "wght": (400, 700)}, inplace=True)
assert {axis.axisTag for axis in core["fvar"].axes} == {"opsz", "wght"}
weight_axis = next(axis for axis in core["fvar"].axes if axis.axisTag == "wght")
assert (weight_axis.minValue, weight_axis.maxValue) == (400, 700)
for ch in "…’·—“”≤≥⌘⌕⋯→←↑↓✓✕❯":
    assert ord(ch) in core.getBestCmap(), f"Core interface glyph missing: {ch}"
core.flavor = "woff2"
core.save(FONTS / "allo-crisp-core.woff2")

# Controls all use this one drawing: 500 weight, 20 px optical size, no
# roundness. Static, eight-glyph cut; OFL/copyright metadata is retained.
symbols = instantiateVariableFont(
    TTFont(SOURCE, recalcTimestamp=False), {"ROND": 0, "opsz": 20, "wght": 500}, inplace=True
)
options = subset.Options()
options.name_IDs = ["*"]
options.name_legacy = True
options.name_languages = ["*"]
cutter = subset.Subsetter(options=options)
cutter.populate(text="✓✕⌕+←→❯⋯")
cutter.subset(symbols)
# The subsetter also retains the chevron's bidi mirror.
assert set(map(ord, "✓✕⌕+←→❯⋯")) <= set(symbols.getBestCmap()), "A symbol is missing"
assert "fvar" not in symbols, "Symbols should be a static cut"
symbols.flavor = "woff2"
symbols.save(FONTS / "allo-symbols.woff2")


def coverage_ranges(font: TTFont) -> list[list[int]]:
    return contiguous_ranges(set(font.getBestCmap()))


def font_entry(path: Path, font: TTFont) -> dict:
    axes = {axis.axisTag: [axis.minValue, axis.maxValue] for axis in font["fvar"].axes} if "fvar" in font else {}
    features = {}
    for table_tag in ("GSUB", "GPOS"):
        if table_tag in font:
            features[table_tag] = sorted({record.FeatureTag for record in font[table_tag].table.FeatureList.FeatureRecord})
    data = path.read_bytes()
    return {
        "file": path.name,
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "weightRange": axes.get("wght"),
        "opticalRange": axes.get("opsz"),
        "unicodeRange": contiguous_ranges(core_codepoints) if path.name == "allo-crisp-core.woff2" else None,
        "coverageRanges": coverage_ranges(font),
        "features": features,
    }


manifest = {
    "version": 1,
    "generatedBy": "scripts/build-allo-fonts.py",
    "core": font_entry(FONTS / "allo-crisp-core.woff2", core),
    "full": font_entry(FONTS / "allo-crisp.woff2", text),
}
(FONTS / "allo-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")

for filename in ("AlloVariable.woff2", "allo-crisp-core.woff2", "allo-crisp.woff2", "allo-symbols.woff2"):
    print(f"{filename}: {(FONTS / filename).stat().st_size:,} bytes")
