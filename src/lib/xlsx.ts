// SPDX-License-Identifier: Apache-2.0

/**
 * Minimal .xlsx (Office Open XML spreadsheet) writer + reader.
 *
 * Scope is deliberately narrow — plain-text grids, which is all the DMN
 * decision-table Excel round-trip needs:
 *   - write: inline-string cells, a bold header style, column widths and an
 *     optional frozen header pane;
 *   - read: shared strings (incl. rich-text runs), inline strings, numbers,
 *     booleans and cached formula results. Formula *errors* are surfaced as
 *     `XlsxCellError` so callers can point the operator at the offending cell.
 *
 * Zip handling is `fflate` (MIT, zero deps). We hand-roll the XML instead of
 * pulling `exceljs` (heavy; drags in dual-licensed `jszip`, which the CI
 * license allow-list rejects) or the npm `xlsx` build (unmaintained on npm,
 * open CVEs — and this reader parses operator-supplied files).
 */

import { strToU8 as fflateStrToU8, strFromU8, unzipSync, zipSync } from "fflate";

// fflate tells files from folders via `instanceof Uint8Array`. A TextEncoder
// from another realm (jsdom under vitest) yields foreign Uint8Arrays that
// fail that check — copy into this realm's Uint8Array.
const strToU8 = (s: string): Uint8Array => new Uint8Array(fflateStrToU8(s));

export interface XlsxSheetInput {
  name: string;
  rows: string[][];
  /** Row indexes (0-based) rendered bold with a shaded fill. */
  headerRows?: number[];
  /** Column indexes (0-based) rendered bold (label column). */
  boldColumns?: number[];
  /** Column widths in Excel character units, by column index. */
  colWidths?: number[];
  /** Freeze rows above / columns left of this cell (0-based). */
  freeze?: { row: number; col: number };
}

export interface XlsxSheet {
  name: string;
  /** Dense grid; missing cells are "". Values are trimmed. */
  rows: string[][];
}

export class XlsxCellError extends Error {
  readonly sheet: string;
  readonly cell: string;
  readonly value: string;
  constructor(sheet: string, cell: string, value: string) {
    super(
      `Sheet "${sheet}", cell ${cell} contains an Excel error (${value}). Excel evaluates entries starting with "=" as formulas — prefix them with an apostrophe (e.g. '== "gold").`,
    );
    this.name = "XlsxCellError";
    this.sheet = sheet;
    this.cell = cell;
    this.value = value;
  }
}

// ─── shared helpers ──────────────────────────────────────────────────

const NS_MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_PKG_REL = "http://schemas.openxmlformats.org/package/2006/relationships";

export function colName(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// XML 1.0 forbids most C0 control chars; Excel refuses files containing them.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const INVALID_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

function esc(s: string): string {
  return s
    .replace(INVALID_XML_CHARS, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Excel sheet names: ≤31 chars, none of []:*?/\ , unique (case-insensitive). */
export function sanitizeSheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw, i) => {
    const base =
      raw
        .replace(/[[\]:*?/\\]/g, "_")
        .replace(/^'+|'+$/g, "")
        .trim()
        .slice(0, 31) || `Sheet${i + 1}`;
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) {
      const suffix = ` (${n})`;
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

// ─── writer ──────────────────────────────────────────────────────────

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="${NS_MAIN}">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE7E9EE"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

// Style ids into cellXfs above.
const S_BOLD = 1;
const S_HEADER = 2;
// Text number-format ("@") for data cells: values the operator types into an
// exported sheet stay text, so `>= 80` / `"gold"` aren't coerced by Excel.
const S_TEXT = 3;

function sheetXml(sheet: XlsxSheetInput): string {
  const header = new Set(sheet.headerRows ?? []);
  const bold = new Set(sheet.boldColumns ?? []);
  const parts: string[] = [];
  parts.push(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`);
  parts.push(`<worksheet xmlns="${NS_MAIN}" xmlns:r="${NS_REL}">`);
  if (sheet.freeze && (sheet.freeze.row > 0 || sheet.freeze.col > 0)) {
    const { row, col } = sheet.freeze;
    const attrs = [
      col > 0 ? `xSplit="${col}"` : "",
      row > 0 ? `ySplit="${row}"` : "",
      `topLeftCell="${colName(col)}${row + 1}"`,
      `activePane="${row > 0 && col > 0 ? "bottomRight" : row > 0 ? "bottomLeft" : "topRight"}"`,
      `state="frozen"`,
    ]
      .filter(Boolean)
      .join(" ");
    parts.push(
      `<sheetViews><sheetView workbookViewId="0"><pane ${attrs}/></sheetView></sheetViews>`,
    );
  }
  if (sheet.colWidths?.length) {
    parts.push("<cols>");
    sheet.colWidths.forEach((w, i) => {
      parts.push(`<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`);
    });
    parts.push("</cols>");
  }
  parts.push("<sheetData>");
  sheet.rows.forEach((row, r) => {
    parts.push(`<row r="${r + 1}">`);
    row.forEach((value, c) => {
      const ref = `${colName(c)}${r + 1}`;
      const style = header.has(r) ? S_HEADER : bold.has(c) ? S_BOLD : S_TEXT;
      if (value === "") {
        parts.push(`<c r="${ref}" s="${style}"/>`);
      } else {
        parts.push(
          `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${esc(value)}</t></is></c>`,
        );
      }
    });
    parts.push("</row>");
  });
  parts.push("</sheetData></worksheet>");
  return parts.join("");
}

export function buildXlsx(sheets: XlsxSheetInput[]): Uint8Array {
  if (sheets.length === 0) throw new Error("A workbook needs at least one sheet");
  const names = sanitizeSheetNames(sheets.map((s) => s.name));
  const files: Record<string, Uint8Array> = {};
  const sheetOverrides = sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");
  files["[Content_Types].xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheetOverrides}</Types>`,
  );
  files["_rels/.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_REL}"><Relationship Id="rId1" Type="${NS_REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  files["xl/workbook.xml"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="${NS_MAIN}" xmlns:r="${NS_REL}"><sheets>${names
      .map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join("")}</sheets></workbook>`,
  );
  files["xl/_rels/workbook.xml.rels"] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS_PKG_REL}">${sheets
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="${NS_REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
      )
      .join(
        "",
      )}<Relationship Id="rId${sheets.length + 1}" Type="${NS_REL}/styles" Target="styles.xml"/></Relationships>`,
  );
  files["xl/styles.xml"] = strToU8(STYLES_XML);
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(
      sheetXml({ ...s, name: names[i] ?? s.name }),
    );
  });
  return zipSync(files, { level: 6 });
}

// ─── reader ──────────────────────────────────────────────────────────

function parseXml(text: string, part: string): Document {
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.getElementsByTagName("parsererror").length > 0) {
    throw new Error(`Invalid XML in workbook part ${part}`);
  }
  return doc;
}

const byLocal = (el: Document | Element, name: string): Element[] =>
  Array.from(el.getElementsByTagNameNS("*", name));

const childrenByLocal = (el: Element, name: string): Element[] =>
  Array.from(el.children).filter((c) => c.localName === name);

/** Text of a <si> / <is> node: plain <t> or rich-text runs, minus phonetic hints. */
function stringItemText(el: Element): string {
  return byLocal(el, "t")
    .filter((t) => t.parentElement?.localName !== "rPh")
    .map((t) => t.textContent ?? "")
    .join("");
}

function resolveTarget(target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const segs = ["xl"];
  for (const seg of target.split("/")) {
    if (seg === "..") segs.pop();
    else if (seg !== "." && seg !== "") segs.push(seg);
  }
  return segs.join("/");
}

function formatNumber(raw: string): string {
  const n = Number(raw);
  // Shortest round-trip form: Excel stores 0.1 as "0.10000000000000001".
  return Number.isFinite(n) ? String(n) : raw;
}

export function readXlsx(data: Uint8Array): XlsxSheet[] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(new Uint8Array(data));
  } catch {
    throw new Error("The file is not an .xlsx workbook (could not unzip it)");
  }
  const text = (path: string): string | null => {
    const f = files[path];
    return f ? strFromU8(f) : null;
  };
  const workbookText = text("xl/workbook.xml");
  if (!workbookText) {
    throw new Error("The file is not an .xlsx workbook (xl/workbook.xml missing)");
  }
  const workbook = parseXml(workbookText, "xl/workbook.xml");

  const rels = new Map<string, { target: string; type: string }>();
  const relsText = text("xl/_rels/workbook.xml.rels");
  if (relsText) {
    for (const r of byLocal(parseXml(relsText, "workbook rels"), "Relationship")) {
      rels.set(r.getAttribute("Id") ?? "", {
        target: resolveTarget(r.getAttribute("Target") ?? ""),
        type: r.getAttribute("Type") ?? "",
      });
    }
  }

  const sharedPath =
    [...rels.values()].find((r) => r.type.endsWith("/sharedStrings"))?.target ??
    "xl/sharedStrings.xml";
  const sharedText = text(sharedPath);
  const shared = sharedText
    ? byLocal(parseXml(sharedText, sharedPath), "si").map(stringItemText)
    : [];

  return byLocal(workbook, "sheet").map((sheetEl, i) => {
    const name = sheetEl.getAttribute("name") ?? `Sheet${i + 1}`;
    const rid = sheetEl.getAttributeNS(NS_REL, "id") ?? sheetEl.getAttribute("r:id") ?? "";
    const path = rels.get(rid)?.target ?? `xl/worksheets/sheet${i + 1}.xml`;
    const sheetText = text(path);
    if (!sheetText) return { name, rows: [] };
    const doc = parseXml(sheetText, path);

    const grid: string[][] = [];
    let nextRow = 0;
    for (const rowEl of byLocal(doc, "row")) {
      const rAttr = Number(rowEl.getAttribute("r"));
      const r = Number.isInteger(rAttr) && rAttr > 0 ? rAttr - 1 : nextRow;
      nextRow = r + 1;
      const row: string[] = [];
      let nextCol = 0;
      for (const c of childrenByLocal(rowEl, "c")) {
        const ref = c.getAttribute("r");
        const m = ref ? /^([A-Z]+)\d+$/i.exec(ref) : null;
        const col = m?.[1] ? colIndex(m[1]) : nextCol;
        nextCol = col + 1;
        const t = c.getAttribute("t") ?? "n";
        const v = childrenByLocal(c, "v")[0]?.textContent ?? "";
        let value: string;
        switch (t) {
          case "s":
            value = shared[Number(v)] ?? "";
            break;
          case "inlineStr": {
            const is = childrenByLocal(c, "is")[0];
            value = is ? stringItemText(is) : "";
            break;
          }
          case "b":
            value = v === "1" ? "true" : v === "0" ? "false" : v;
            break;
          case "e":
            throw new XlsxCellError(name, ref ?? `${colName(col)}${r + 1}`, v);
          case "str":
            value = v;
            break;
          default:
            value = v === "" ? "" : formatNumber(v);
        }
        while (row.length < col) row.push("");
        row[col] = value.trim();
      }
      while (grid.length < r) grid.push([]);
      grid[r] = row;
    }
    const width = Math.max(0, ...grid.map((row) => row.length));
    return { name, rows: grid.map((row) => [...row, ...Array(width - row.length).fill("")]) };
  });
}
