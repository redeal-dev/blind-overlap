import { describe, expect, it } from "vitest";
import {
  detectCsvHeader,
  escapeCsvCell,
  extractColumn,
  MAX_CSV_BYTES,
  parseCsv,
  parsePastedText,
  readCsvFile,
  toCsv,
} from "../../src/protocol/csv";

describe("parseCsv (RFC 4180)", () => {
  it("handles quoted commas, escaped quotes, CRLF, LF, and BOM", () => {
    expect(parseCsv('a,b\r\n"c,d","e""f"\r\n')).toEqual([
      ["a", "b"],
      ["c,d", 'e"f'],
    ]);
    expect(parseCsv("\ufeffdomain\nacme.com\ncontoso.com\n")).toEqual([
      ["domain"],
      ["acme.com"],
      ["contoso.com"],
    ]);
    expect(parseCsv("a,b\nc,d")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("handles embedded newlines inside quoted fields and preserves interior blank rows", () => {
    expect(parseCsv('name,note\r\n"Acme, Inc.","line1\nline2"\r\n')).toEqual([
      ["name", "note"],
      ["Acme, Inc.", "line1\nline2"],
    ]);
    expect(parseCsv("a\n\nb\n")).toEqual([["a"], [""], ["b"]]);
    expect(parseCsv("")).toEqual([]);
  });

  it("rejects unterminated quoted fields", () => {
    expect(() => parseCsv('"acme.com')).toThrow(/Unterminated/);
  });
});

describe("readCsvFile size cap", () => {
  it("rejects files over 5 MiB before calling text()", async () => {
    let readCalled = false;
    const file = {
      name: "huge.csv",
      size: MAX_CSV_BYTES + 1,
      text: async () => {
        readCalled = true;
        return "acme.com";
      },
    };
    await expect(readCsvFile(file)).rejects.toThrow(/5 MiB/);
    expect(readCalled).toBe(false);
  });

  it("reads files at or below the cap", async () => {
    const file = { name: "list.csv", size: 20, text: async () => "domain\r\nacme.com\r\n" };
    await expect(readCsvFile(file)).resolves.toEqual({
      name: "list.csv",
      rows: [["domain"], ["acme.com"]],
    });
  });
});

describe("csv header detection and column extraction", () => {
  it("prefers preset-matching headers and falls back to common headers", () => {
    const rows = [
      ["company", "domain"],
      ["Acme", "acme.com"],
    ];
    expect(detectCsvHeader(rows, "domains")).toEqual({ header: true, column: 1 });
    expect(detectCsvHeader(rows, "exact")).toEqual({ header: true, column: 0 });
    expect(detectCsvHeader([["email"], ["a@acme.com"]], "emails")).toEqual({ header: true, column: 0 });
    expect(
      detectCsvHeader(
        [
          ["foo", "URL"],
          ["x", "acme.com"],
        ],
        "domains",
      ),
    ).toEqual({
      header: true,
      column: 1,
    });
    expect(
      detectCsvHeader(
        [
          ["foo", "bar"],
          ["1", "2"],
        ],
        "domains",
      ),
    ).toEqual({ header: false, column: 0 });
    expect(detectCsvHeader([], "domains")).toEqual({ header: false, column: 0 });
  });

  it("drops the first non-empty row when header is checked and tolerates short rows", () => {
    const rows = [["", ""], ["name", "domain"], ["Acme", "acme.com"], ["Short"]];
    expect(extractColumn(rows, true, 1)).toEqual(["acme.com", ""]);
    expect(extractColumn(rows, false, 0)).toEqual(["", "name", "Acme", "Short"]);
  });
});

describe("parsePastedText column-splitting rules", () => {
  it("treats single-column lines as raw items (never splits 'Acme, Inc.')", () => {
    const t = parsePastedText("Acme, Inc.", "exact");
    expect(t.isTable).toBe(false);
    expect(extractColumn(t.rows, false, 0)).toEqual(["Acme, Inc."]);
  });

  it("splits identical multi-column comma rows only for non-exact presets", () => {
    const text = "Acme, Inc.\nBeta, LLC";
    const exact = parsePastedText(text, "exact");
    expect(exact.isTable).toBe(false);
    expect(extractColumn(exact.rows, false, 0)).toEqual(["Acme, Inc.", "Beta, LLC"]);
    const domains = parsePastedText(text, "domains");
    expect(domains.isTable).toBe(true);
    expect(domains.rows).toEqual([
      ["Acme", " Inc."],
      ["Beta", " LLC"],
    ]);
  });

  it("triggers comma splitting for header rows even in exact mode (>= 2 non-empty rows)", () => {
    const text = "company,domain\nAcme,acme.com";
    const t = parsePastedText(text, "exact");
    expect(t.isTable).toBe(true);
    expect(detectCsvHeader(t.rows, "domains")).toEqual({ header: true, column: 1 });
    expect(extractColumn(t.rows, true, 1)).toEqual(["acme.com"]);
  });

  it("does not comma-split a single header-only line or ragged rows", () => {
    expect(parsePastedText("company,domain", "domains").isTable).toBe(false);
    const ragged = parsePastedText("a.com,x\nb.com,y,z", "domains");
    expect(ragged.isTable).toBe(false);
    expect(extractColumn(ragged.rows, false, 0)).toEqual(["a.com,x", "b.com,y,z"]);
  });

  it("always splits TSV on tabs and tolerates unterminated quotes as raw lines", () => {
    const tsv = parsePastedText("acme.com\tnote\ncontoso.com\tx\n", "domains");
    expect(tsv.isTable).toBe(true);
    expect(extractColumn(tsv.rows, false, 0)).toEqual(["acme.com", "contoso.com"]);
    const quoted = parsePastedText('"Acme, Inc.', "domains");
    expect(quoted.isTable).toBe(false);
    expect(extractColumn(quoted.rows, false, 0)).toEqual(['"Acme, Inc.']);
  });

  it("drops trailing blank lines, counts interior blanks, and strips leading UTF-8 BOM", () => {
    const t = parsePastedText("acme.com\n\ncontoso.com\n\n", "domains");
    expect(t.isTable).toBe(false);
    expect(extractColumn(t.rows, false, 0)).toEqual(["acme.com", "", "contoso.com"]);
    const bomPlain = parsePastedText("\ufeffacme.com\ncontoso.com\n", "domains");
    expect(bomPlain.isTable).toBe(false);
    expect(extractColumn(bomPlain.rows, false, 0)).toEqual(["acme.com", "contoso.com"]);
    const bomTsv = parsePastedText("\ufeffacme.com\tnote\ncontoso.com\tx\n", "domains");
    expect(bomTsv.isTable).toBe(true);
    expect(extractColumn(bomTsv.rows, false, 0)).toEqual(["acme.com", "contoso.com"]);
  });
});

describe("formula-safe CSV export", () => {
  it("prefixes dangerous cells with apostrophe before RFC 4180 quoting", () => {
    expect(escapeCsvCell("acme.com")).toBe("acme.com");
    expect(escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeCsvCell("+1")).toBe("'+1");
    expect(escapeCsvCell("-1")).toBe("'-1");
    expect(escapeCsvCell("@cmd")).toBe("'@cmd");
    expect(escapeCsvCell("  =cmd")).toBe("'  =cmd");
    expect(escapeCsvCell("\t=cmd")).toBe("'\t=cmd");
    expect(escapeCsvCell("\r=cmd")).toBe('"\'\r=cmd"');
    expect(escapeCsvCell("\n=cmd")).toBe('"\'\n=cmd"');
    expect(escapeCsvCell("=1,2")).toBe('"\'=1,2"');
    expect(escapeCsvCell('hello, "world"')).toBe('"hello, ""world"""');
    expect(escapeCsvCell("safe, value")).toBe('"safe, value"');
  });

  it("renders CRLF rows via toCsv", () => {
    expect(
      toCsv([
        ["Item", "Tag"],
        ["=evil", "abc"],
      ]),
    ).toBe("Item,Tag\r\n'=evil,abc\r\n");
  });
});
