/**
 * Web fonts for an exported SVG. An SVG opened on its own, or shown as an
 * `<img>`, can't load fonts from anywhere, so the faces its text uses are
 * copied in as data URLs. They're found in the page's own style sheets (the
 * `@font-face` rules that loaded them for the board), so any web font works,
 * not just the ones known here, and only faces whose weight and characters
 * the text uses are copied: Kalam's Devanagari face is 109 KB on its own.
 */

/** What the text in an export used. */
export interface FontUse {
  /** CSS fonts, as `ctx.font` takes them. */
  readonly fonts: Iterable<string>;
  /** Every character set in them. */
  readonly text: string;
}

/** Font families wanted, lower case, each with the weights wanted in it. */
export function fontNeeds(fonts: Iterable<string>): Map<string, Set<number>> {
  const needs = new Map<string, Set<number>>();
  for (const font of fonts) {
    const sized = /(?:^|\s)[\d.]+(?:px|pt|em|rem|%)(?:\/\S+)?\s+(.+)$/.exec(font);
    if (!sized) continue;
    const before = font.slice(0, sized.index + 1);
    const weight = /\bbold\b/.test(before) ? 700 : Number(/\b([1-9]00)\b/.exec(before)?.[1] ?? 400);
    for (const family of familyList(sized[1] as string)) {
      const weights = needs.get(family) ?? new Set();
      weights.add(weight);
      needs.set(family, weights);
    }
  }
  return needs;
}

/** `Kalam, "Comic Sans MS", cursive` as ["kalam", "comic sans ms", "cursive"]. */
export function familyList(value: string): string[] {
  return value
    .split(",")
    .map((f) =>
      f
        .trim()
        .replace(/^(['"])(.*)\1$/, "$2")
        .toLowerCase(),
    )
    .filter((f) => f !== "");
}

/** The code point ranges of a CSS `unicode-range`; empty means all of them. */
export function unicodeRanges(value: string): [number, number][] {
  const ranges: [number, number][] = [];
  for (const part of value.split(",")) {
    const m = /^\s*u\+([0-9a-f?]{1,6})(?:-([0-9a-f]{1,6}))?\s*$/i.exec(part);
    if (!m) continue;
    const start = m[1] as string;
    if (start.includes("?"))
      ranges.push([
        Number.parseInt(start.replace(/\?/g, "0"), 16),
        Number.parseInt(start.replace(/\?/g, "f"), 16),
      ]);
    else {
      const from = Number.parseInt(start, 16);
      ranges.push([from, m[2] ? Number.parseInt(m[2], 16) : from]);
    }
  }
  return ranges;
}

/** True when a face with `range` has a glyph for any character in `text`. */
export function rangeCovers(range: string, text: string): boolean {
  const ranges = unicodeRanges(range);
  if (ranges.length === 0) return true;
  for (const char of text) {
    const code = char.codePointAt(0) as number;
    if (ranges.some(([from, to]) => code >= from && code <= to)) return true;
  }
  return false;
}

/** True when a face declared with CSS `font-weight` value `value` is one of `weights`. */
export function weightMatches(value: string, weights: Set<number>): boolean {
  const numbers = value
    .trim()
    .split(/\s+/)
    .filter((w) => w !== "")
    .map((w) => (w === "normal" ? 400 : w === "bold" ? 700 : Number(w)))
    .filter((w) => Number.isFinite(w));
  if (numbers.length === 0) return weights.has(400);
  const [low, high = low] = numbers as [number, number?];
  return [...weights].some((w) => w >= low && w <= (high as number));
}

/** The best source in a CSS `src`: WOFF2 if there's one, else the first URL. */
export function pickSource(src: string): { url: string; format: string | null } | null {
  const found: { url: string; format: string | null }[] = [];
  const re = /url\(\s*(['"]?)(.*?)\1\s*\)(?:\s*format\(\s*['"]?([\w-]+)['"]?\s*\))?/g;
  for (let m = re.exec(src); m; m = re.exec(src))
    found.push({ url: m[2] as string, format: m[3]?.toLowerCase() ?? null });
  return found.find((f) => f.format === "woff2") ?? found[0] ?? null;
}

/**
 * `@font-face` rules, with the font files inlined, for the web fonts `use`
 * needs. A face that can't be read (a style sheet from another site, a file
 * that won't load) is left out: the SVG then falls back as it would have.
 */
export async function embeddedFontCss(use: FontUse, doc: Document = document): Promise<string> {
  const needs = fontNeeds(use.fonts);
  if (needs.size === 0 || use.text === "") return "";
  const faces: { rule: CSSStyleDeclaration; url: URL; format: string | null }[] = [];
  const seen = new Set<string>();
  const visit = (rules: CSSRuleList, base: string) => {
    for (const rule of Array.from(rules)) {
      const nested = (rule as CSSGroupingRule).cssRules;
      if (nested) visit(nested, base);
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const { style } = rule;
      const family = familyList(style.getPropertyValue("font-family"))[0];
      const weights = family === undefined ? undefined : needs.get(family);
      if (!weights || !weightMatches(style.getPropertyValue("font-weight"), weights)) continue;
      if (!rangeCovers(style.getPropertyValue("unicode-range"), use.text)) continue;
      const source = pickSource(style.getPropertyValue("src"));
      if (!source) continue;
      let url: URL;
      try {
        url = new URL(source.url, base);
      } catch {
        continue;
      }
      if (seen.has(url.href)) continue;
      seen.add(url.href);
      faces.push({ rule: style, url, format: source.format });
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      // Another site's style sheet, which the page may not read.
      continue;
    }
    visit(rules, sheet.href ?? doc.baseURI);
  }
  const css = await Promise.all(
    faces.map(async ({ rule, url, format }) => {
      const data = await inline(url, format).catch(() => null);
      if (!data) return "";
      const descriptors = [
        "font-family",
        "font-style",
        "font-weight",
        "font-stretch",
        "unicode-range",
      ]
        .map((name) => [name, rule.getPropertyValue(name)] as const)
        .filter(([, value]) => value !== "")
        .map(([name, value]) => `${name}:${value};`)
        .join("");
      return `@font-face{${descriptors}src:url(${data})${format ? ` format("${format}")` : ""}}`;
    }),
  );
  return css.join("");
}

const MIME: Record<string, string> = {
  woff2: "font/woff2",
  woff: "font/woff",
  truetype: "font/ttf",
  opentype: "font/otf",
};

/** The file at `url` as a data URL. */
async function inline(url: URL, format: string | null): Promise<string | null> {
  if (url.protocol === "data:") return url.href;
  const response = await fetch(url);
  if (!response.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const type = (format && MIME[format]) || response.headers.get("content-type") || "font/woff2";
  return `data:${type};base64,${btoa(binary)}`;
}
