import { describe, expect, it } from "vitest";
import { checkImage, isSafeSvg, parseIconLinks, parseManifestIcons, parseSizes, rankIcons, sniffImage } from "./icons";

const PAGE = "https://www.example.com/home";

describe("parseIconLinks", () => {
  it("reads icon, apple-touch-icon, sizes and types, and skips mask icons", () => {
    const html = `<!doctype html><html><head>
      <link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
      <LINK REL='icon' HREF='/favicon-192.png' SIZES='192x192'>
      <link rel="apple-touch-icon" href="https://cdn.example.com/apple.png">
      <link rel="mask-icon" href="/mask.svg" color="#000">
      <link rel="shortcut icon" href="/favicon.ico">
      <link rel="icon" type="image/svg+xml" href="icon.svg">
      <link rel="icon" href="http://insecure.example.com/x.png" sizes="64x64">
      <link rel="stylesheet" href="/a.css">
      <link rel="manifest" href="/site.webmanifest">
    </head></html>`;
    const { icons, manifest } = parseIconLinks(html, PAGE);
    expect(manifest).toBe("https://www.example.com/site.webmanifest");
    expect(icons).toEqual([
      { url: "https://www.example.com/favicon-32.png", size: 32, kind: "png", source: "icon" },
      { url: "https://www.example.com/favicon-192.png", size: 192, kind: "png", source: "icon" },
      { url: "https://cdn.example.com/apple.png", size: 180, kind: "png", source: "apple-touch-icon" },
      { url: "https://www.example.com/favicon.ico", size: 0, kind: "ico", source: "icon" },
      { url: "https://www.example.com/icon.svg", size: Infinity, kind: "svg", source: "icon" },
    ]);
  });

  it("honors <base href> and decodes entities", () => {
    const html = `<base href="https://static.example.com/assets/"><link href="i.png?a=1&amp;b=2" rel="icon">`;
    const { icons } = parseIconLinks(html, PAGE);
    expect(icons[0].url).toBe("https://static.example.com/assets/i.png?a=1&b=2");
  });

  it("returns nothing for a page without icons", () => {
    expect(parseIconLinks("<html><body>hi</body></html>", PAGE)).toEqual({ icons: [], manifest: null });
  });
});

describe("parseManifestIcons", () => {
  it("reads icons, skips monochrome and bad JSON", () => {
    const json = JSON.stringify({
      icons: [
        { src: "/android-512.png", sizes: "512x512", type: "image/png" },
        { src: "/android-1024.png", sizes: "1024x1024", type: "image/png" },
        { src: "/mono.png", sizes: "192x192", purpose: "monochrome" },
        { src: "/maskable.png", sizes: "192x192", purpose: "any maskable" },
      ],
    });
    const icons = parseManifestIcons(json, "https://www.example.com/site.webmanifest");
    expect(icons.map((i) => [i.url, i.size])).toEqual([
      ["https://www.example.com/android-512.png", 512],
      ["https://www.example.com/android-1024.png", 1024],
      ["https://www.example.com/maskable.png", 192],
    ]);
    expect(parseManifestIcons("{not json", "https://www.example.com/m.json")).toEqual([]);
  });
});

describe("rankIcons", () => {
  it("prefers the largest PNG at or under 512px, then SVG, then ICO", () => {
    const ranked = rankIcons([
      { url: "https://e.com/a.ico", size: 48, kind: "ico", source: "icon" },
      { url: "https://e.com/b.svg", size: Infinity, kind: "svg", source: "icon" },
      { url: "https://e.com/c-32.png", size: 32, kind: "png", source: "icon" },
      { url: "https://e.com/d-1024.png", size: 1024, kind: "png", source: "manifest" },
      { url: "https://e.com/e-512.png", size: 512, kind: "png", source: "manifest" },
      { url: "https://e.com/f-180.png", size: 180, kind: "png", source: "apple-touch-icon" },
      { url: "https://e.com/c-32.png", size: 32, kind: "png", source: "icon" },
    ]);
    expect(ranked.map((i) => i.url)).toEqual([
      "https://e.com/e-512.png",
      "https://e.com/f-180.png",
      "https://e.com/c-32.png",
      "https://e.com/b.svg",
      "https://e.com/a.ico",
    ]);
  });

  it("parses sizes", () => {
    expect(parseSizes("16x16 32x32 48x48")).toBe(48);
    expect(parseSizes("any")).toBe(Infinity);
    expect(parseSizes(undefined)).toBe(0);
  });
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const ICO = new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16]);
const enc = (s: string) => new TextEncoder().encode(s);

describe("sniffImage and checkImage", () => {
  it("recognizes image signatures", () => {
    expect(sniffImage(PNG)).toBe("png");
    expect(sniffImage(ICO)).toBe("ico");
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("jpeg");
    expect(sniffImage(enc("GIF89a...."))).toBe("gif");
    expect(sniffImage(enc("RIFF\0\0\0\0WEBPVP8 "))).toBe("webp");
    expect(sniffImage(enc('<?xml version="1.0"?>\n<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBe("svg");
    expect(sniffImage(enc("<html><body></body></html>"))).toBeNull();
  });

  it("refuses kinds not allowed for the source", () => {
    expect(checkImage(ICO, ["png", "jpeg", "webp", "svg"]).ok).toBe(false);
    expect(checkImage(PNG, ["png"])).toMatchObject({ ok: true, contentType: "image/png", ext: "png" });
    expect(checkImage(new Uint8Array(), ["png"]).ok).toBe(false);
    expect(checkImage(new Uint8Array(1024 * 1024 + 1).fill(0x89), ["png"]).ok).toBe(false);
  });
});

describe("isSafeSvg", () => {
  const ok = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${body}</svg>`;
  it.each([
    [ok('<path d="M0 0h1v1z" fill="url(#g)"/><use href="#a"/><use xlink:href="#b"/>'), true],
    [ok("<script>alert(1)</script>"), false],
    [ok('<rect onload="alert(1)"/>'), false],
    [ok('<rect ONCLICK = "x"/>'), false],
    [ok("<foreignObject><div/></foreignObject>"), false],
    [ok('<image href="https://evil.example.com/x.png"/>'), false],
    [ok('<use xlink:href="other.svg#a"/>'), false],
    [ok('<rect style="fill:url(https://evil.example.com/x)"/>'), false],
    [ok("<style>@import url(x.css);</style>"), false],
    [ok('<a href="javascript:alert(1)"><rect/></a>'), false],
    ['<!DOCTYPE svg [<!ENTITY x "y">]><svg/>', false],
  ])("%s -> %s", (svg, safe) => {
    expect(isSafeSvg(svg)).toBe(safe);
  });
});
