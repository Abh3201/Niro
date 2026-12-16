import { describe, expect, it } from "vitest";
import {
  familyList,
  fontNeeds,
  pickSource,
  rangeCovers,
  unicodeRanges,
  weightMatches,
} from "./font-embed";

describe("fontNeeds", () => {
  it("reads families and weights from canvas fonts", () => {
    const needs = fontNeeds([
      '100px Kalam, "Comic Sans MS", cursive',
      'italic bold 100px Kalam, "Comic Sans MS", cursive',
      "600 12.5px/1.2 'Inter'",
    ]);
    expect([...(needs.get("kalam") ?? [])]).toEqual([400, 700]);
    expect([...(needs.get("comic sans ms") ?? [])]).toEqual([400, 700]);
    expect([...(needs.get("inter") ?? [])]).toEqual([600]);
  });

  it("splits family lists, quotes off", () => {
    expect(familyList(` "Kalam" , 'A B', serif`)).toEqual(["kalam", "a b", "serif"]);
  });
});

describe("unicode ranges", () => {
  it("reads single points, spans and wildcards", () => {
    expect(unicodeRanges("U+0000-00FF, U+0131, u+4??")).toEqual([
      [0, 0xff],
      [0x131, 0x131],
      [0x400, 0x4ff],
    ]);
  });

  it("covers text with any character in range, and all text when unset", () => {
    expect(rangeCovers("U+0900-097F", "Hello")).toBe(false);
    expect(rangeCovers("U+0900-097F", "Hi नमस्ते")).toBe(true);
    expect(rangeCovers("", "anything")).toBe(true);
  });
});

describe("weightMatches", () => {
  it("matches keywords, numbers and variable ranges", () => {
    expect(weightMatches("normal", new Set([400]))).toBe(true);
    expect(weightMatches("700", new Set([400]))).toBe(false);
    expect(weightMatches("100 900", new Set([700]))).toBe(true);
    expect(weightMatches("", new Set([400]))).toBe(true);
  });
});

describe("pickSource", () => {
  it("prefers WOFF2", () => {
    expect(
      pickSource(`url("/a.woff") format("woff"), url(/assets/a.woff2) format("woff2")`),
    ).toEqual({ url: "/assets/a.woff2", format: "woff2" });
  });

  it("takes the first URL when none says WOFF2", () => {
    expect(pickSource(`local("X"), url('a.ttf')`)).toEqual({ url: "a.ttf", format: null });
  });
});
