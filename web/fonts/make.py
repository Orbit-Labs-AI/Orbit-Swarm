"""Makes funnel.woff2 from Funnel Sans (OFL, github.com/google/fonts, ofl/funnelsans/FunnelSans[wght].ttf) so that it stands beside PingFang SC as if both were one face.

    python3 make.py FunnelSans.ttf funnel.woff2        needs fonttools and brotli

1. The letters are 4 % larger: capitals and figures are as tall beside the Chinese characters as in the system's own pairing (0.70 em, x-height 0.52 em).
2. Weight 400 to 600 is drawn with the original's 330 to 500: the stems are 0.083, 0.10 and 0.114 em, those of PingFang SC Regular, Medium and Semibold.
3. Ascent and descent put the middle of a line at the middle of what stands in it: 0.351 em above the baseline for a capital or a figure, 0.360 for a Chinese
   word. So words of both languages stand in the middle of every box with equal padding, and beside every icon, at one, two and three pixels per px.
"""
import sys
from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

source, target = sys.argv[1:3]
font = instantiateVariableFont(TTFont(source), {"wght": (330, 330, 500)})
weight = font["fvar"].axes[0]
weight.minValue = weight.defaultValue = 400
weight.maxValue = 600
for table in ("avar", "STAT"):
    if table in font: del font[table]
font["fvar"].instances = []

options = Options()
options.layout_features = ["kern", "mark", "mkmk", "ccmp", "locl", "liga", "case", "tnum", "pnum", "frac", "sups", "ordn"]
options.name_IDs = [0, 1, 2, 5, 13, 14]
options.hinting = False
subsetter = Subsetter(options)
subsetter.populate(unicodes=font.getBestCmap())
subsetter.subset(font)

em = round(font["head"].unitsPerEm / 1.04)
font["head"].unitsPerEm = em
up, down = round(0.963 * em), round(0.2445 * em)
lines, metrics = font["hhea"], font["OS/2"]
lines.ascent, lines.descent, lines.lineGap = up, -down, 0
metrics.sTypoAscender, metrics.sTypoDescender, metrics.sTypoLineGap = up, -down, 0
metrics.usWinAscent, metrics.usWinDescent = max(up, metrics.usWinAscent), max(down, metrics.usWinDescent)
metrics.fsSelection |= 1 << 7
metrics.usWeightClass = 400
font["name"].setName("Funnel Sans, fitted to PingFang SC for the page of the swarm", 5, 3, 1, 0x409)
font.flavor = "woff2"
font.save(target)
