"""Makes letters.json from the letters of the page (web/fonts): so few of them that every diagram can carry them along, and how wide each one is.

    python3 tools/pictures/letters.py        needs fonttools and brotli

A picture in a README can load nothing, so a diagram brings its Latin letters with it. Chinese characters come from the reader's system, as on the page; they are all one em wide.
"""
import base64, io, json, pathlib
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

fonts = pathlib.Path(__file__).parents[2] / "web/fonts"
letters = [*range(0x20, 0x7F), *map(ord, "“”‘’–—…·×°±→←≤≥µé")]


def few(name):
    font = TTFont(fonts / name)
    options = Options(flavor="woff2", layout_features=["kern"], hinting=False, name_IDs=[0, 13, 14])
    subsetter = Subsetter(options)
    subsetter.populate(unicodes=letters)
    subsetter.subset(font)
    font.flavor, out = "woff2", io.BytesIO()
    font.save(out)
    return base64.b64encode(out.getvalue()).decode()


def widths(name, weight):
    font = instantiateVariableFont(TTFont(fonts / name), {"wght": weight})
    known, advance, em = font.getBestCmap(), font["hmtx"], font["head"].unitsPerEm
    return {chr(one): round(1000 * advance[known[one]][0] / em) for one in letters if one in known}


made = {"funnel": few("funnel.woff2"), "code": few("source-code.woff2"), "wide": {str(weight): widths("funnel.woff2", weight) for weight in (400, 500, 600)}}
pathlib.Path(__file__).with_name("letters.json").write_text(json.dumps(made, ensure_ascii=False, separators=(",", ":")) + "\n")
print({name: len(made[name]) for name in ("funnel", "code")}, "letters in base64,", len(made["wide"]["400"]), "widths")
