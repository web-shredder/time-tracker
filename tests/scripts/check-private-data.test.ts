import { describe, expect, it } from "vitest";
import { applyAllow, genericFindings, parseAllowlist, parseDenylist, scanBuffer } from "../../scripts/check-private-data.mjs";

type Finding = { file: string; line: number; kind: string; detail: string };

// Built from parts so this file does not match the patterns it tests.
const REAL_EMAIL = "jo" + "@" + "realcompany.co";
const HOME_PATH = "/Us" + "ers/someone/project";

describe("genericFindings", () => {
  it("passes reserved example addresses and package versions", () => {
    expect(genericFindings("mail pat@example.com or a@b.example.org, or x@site.test")).toEqual([]);
    expect(genericFindings('"react@19.3.0"')).toEqual([]);
  });

  it("flags other email addresses, home paths and key shapes, masking the match", () => {
    const names = (line: string) => genericFindings(line).map((f: { name: string }) => f.name);
    expect(names(`contact ${REAL_EMAIL}`)).toEqual(["email address"]);
    expect(names(`open ${HOME_PATH}`)).toEqual(["home directory path"]);
    expect(names("key sk-ant-" + "a".repeat(30))).toEqual(["Anthropic or OpenAI key"]);
    expect(names("sb_secret_" + "b".repeat(20))).toEqual(["Supabase key"]);
    expect(names("postgresql://user:" + "hunter22" + "@db.example.com:5432/postgres")).toEqual(["database URL with a password"]);
    const [f] = genericFindings(`contact ${REAL_EMAIL}`);
    expect(f.preview).not.toContain("realcompany");
  });

  it("skips lines with the allow marker", () => {
    expect(genericFindings(`${REAL_EMAIL} // private-data-check: ` + "allow")).toEqual([]);
  });
});

describe("denylist", () => {
  it("matches case-insensitively on word boundaries and reports the denylist line, not the text", () => {
    const list = parseDenylist("# comment\nclient\tAcme Rockets\nperson\tPat Quill\n");
    const out: Finding[] = [];
    scanBuffer("a.ts", Buffer.from("const a = 'ACME   rockets';\nconst b = 'Acme Rocketship';\n"), { denylist: list, generic: false }, out);
    expect(out).toEqual([{ file: "a.ts", line: 1, kind: "denylist", detail: "denylist line 2 (client)" }]);
    expect(JSON.stringify(out)).not.toMatch(/acme/i);
  });

  it("searches binary files for entries", () => {
    const list = parseDenylist("Pat Quill\n");
    const out: Finding[] = [];
    scanBuffer("x.png", Buffer.concat([Buffer.from([0x89, 0x50, 0, 0]), Buffer.from("tEXtAuthor Pat Quill")]), { denylist: list, generic: true }, out);
    expect(out).toHaveLength(1);
    expect(out[0].detail).toContain("binary file");
  });
});

describe("allowlist", () => {
  it("allows only the exact string in the named file", () => {
    const list = parseDenylist("agency\tAcme Rockets\n");
    const allow = parseAllowlist("LICENSE\tCopyright Acme Rockets\nlogo.svg\t*\n");
    const text = Buffer.from("Copyright Acme Rockets\nAcme Rockets again\n");
    const out: Finding[] = [];
    const allowed = new Map<string, number>();
    scanBuffer("LICENSE", text, { denylist: list, generic: true, allow, allowed }, out);
    expect(out.map((f) => f.line)).toEqual([2]);
    expect(allowed.get("LICENSE")).toBe(1);
    const other: Finding[] = [];
    scanBuffer("README.md", Buffer.from("Copyright Acme Rockets"), { denylist: list, generic: true, allow, allowed }, other);
    expect(other).toHaveLength(1);
    const art: Finding[] = [];
    scanBuffer("logo.svg", Buffer.from("<svg>Acme Rockets</svg>"), { denylist: list, generic: true, allow, allowed }, art);
    expect(art).toEqual([]);
  });

  it("blanks every occurrence and keeps the line length", () => {
    expect(applyAllow("ab x ab", ["ab"])).toEqual({ line: "   x   ", count: 2 });
  });
});
