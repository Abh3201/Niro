import { describe, expect, it } from "vitest";
import { SvgContext } from "./svg-context";

const BOX = { x: 0, y: 0, w: 100, h: 100 };
/** Ten units a character, whatever the font. */
const measure = (_font: string, text: string) => text.length * 10;

describe("SvgContext text", () => {
  it("pins text to the width it measured, so another font can't run on", () => {
    const svg = new SvgContext(measure);
    svg.font = "100px Kalam, cursive";
    svg.fillText("Hello", 0, 0);
    expect(svg.toSvg(BOX, 100, 100)).toContain('textLength="50" lengthAdjust="spacingAndGlyphs"');
  });

  it("squeezes text wider than maxWidth, as a canvas does", () => {
    const svg = new SvgContext(measure);
    svg.fillText("Hello", 0, 0, 32);
    expect(svg.toSvg(BOX, 100, 100)).toContain('textLength="32"');
  });

  it("leaves widths alone with nothing to measure them", () => {
    const svg = new SvgContext();
    svg.fillText("Hello", 0, 0, 32);
    expect(svg.toSvg(BOX, 100, 100)).not.toContain("textLength");
  });

  it("notes the fonts and characters set, for embedding", () => {
    const svg = new SvgContext();
    svg.font = "bold 100px Kalam";
    svg.fillText("abba", 0, 0);
    svg.font = "100px serif";
    svg.fillText("c", 0, 0);
    expect([...svg.fonts]).toEqual(["bold 100px Kalam", "100px serif"]);
    expect(svg.text).toBe("abc");
  });

  it("puts a style sheet in defs, with no markup able to break out", () => {
    const svg = new SvgContext();
    svg.fillRect(0, 0, 1, 1);
    const out = svg.toSvg(BOX, 100, 100, '@font-face{font-family:"K</style><x>&"}');
    expect(out).toContain(
      '<defs><style>@font-face{font-family:"K\\3c /style>\\3c x>\\26 "}</style></defs>',
    );
  });
});
