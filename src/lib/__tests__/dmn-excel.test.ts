// SPDX-License-Identifier: Apache-2.0

import { readFileSync } from "node:fs";
import path from "node:path";
import { DmnModdle } from "dmn-moddle";
import { strToU8 as rawStrToU8, strFromU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { applySheetToDecision, decisionTableToSheet, parseDecisionSheet } from "../dmn-excel";
import { buildXlsx, colIndex, colName, readXlsx, sanitizeSheetNames, XlsxCellError } from "../xlsx";

// jsdom realm workaround — see src/lib/xlsx.ts
const strToU8 = (s: string) => new Uint8Array(rawStrToU8(s));

// biome-ignore lint/suspicious/noExplicitAny: dmn-moddle BO shapes are dynamic
type AnyBo = any;

const FIXTURE = readFileSync(
  path.resolve(process.cwd(), "e2e/fixtures/flowable-decision.dmn"),
  "utf8",
);

const load = async () => {
  const moddle = new DmnModdle();
  const { rootElement } = await moddle.fromXML(FIXTURE);
  return { moddle, defs: rootElement as AnyBo };
};
const decisionOf = (defs: AnyBo) => defs.drgElement.find((e: AnyBo) => e.$type === "dmn:Decision");
const tableOf = (defs: AnyBo) =>
  defs.drgElement.find((e: AnyBo) => e.$type === "dmn:Decision").decisionLogic;

describe("xlsx helpers", () => {
  it("converts column letters both ways", () => {
    for (const [i, s] of [
      [0, "A"],
      [25, "Z"],
      [26, "AA"],
      [701, "ZZ"],
      [702, "AAA"],
    ] as const) {
      expect(colName(i)).toBe(s);
      expect(colIndex(s)).toBe(i);
    }
  });

  it("sanitizes and de-duplicates sheet names", () => {
    expect(sanitizeSheetNames(["a/b", "A_B", "x".repeat(40), ""])).toEqual([
      "a_b",
      "A_B (2)",
      "x".repeat(31),
      "Sheet4",
    ]);
  });

  it("round-trips a grid including XML-special characters", () => {
    const rows = [
      ["Head", "<&>\"'"],
      ["", "${a >= 1 && b < 2}"],
    ];
    const out = readXlsx(buildXlsx([{ name: "S", rows, headerRows: [0] }]));
    expect(out).toEqual([{ name: "S", rows }]);
  });

  it("reads shared strings, rich text, numbers, booleans and gaps", () => {
    const sheet = `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
      <row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>
      <row r="3"><c r="B3"><v>0.10000000000000001</v></c><c r="C3" t="b"><v>1</v></c><c r="D3" t="str"><f>A1</f><v>calc</v></c></row>
    </sheetData></worksheet>`;
    const shared = `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <si><t>plain</t></si><si><r><t>ri</t></r><r><t>ch</t></r><rPh><t>x</t></rPh></si></sst>`;
    const zip = zipSync({
      "xl/workbook.xml": strToU8(
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Data" sheetId="1" r:id="rId7"/></sheets></workbook>`,
      ),
      "xl/_rels/workbook.xml.rels": strToU8(
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="x/worksheet" Target="/xl/worksheets/data.xml"/><Relationship Id="rId8" Type="x/sharedStrings" Target="strings.xml"/></Relationships>`,
      ),
      "xl/worksheets/data.xml": strToU8(sheet),
      "xl/strings.xml": strToU8(shared),
    });
    expect(readXlsx(zip)).toEqual([
      {
        name: "Data",
        rows: [
          ["plain", "", "rich", ""],
          ["", "", "", ""],
          ["", "0.1", "true", "calc"],
        ],
      },
    ]);
  });

  it("reports Excel formula errors with the cell reference", () => {
    const zip = zipSync({
      "xl/workbook.xml": strToU8(
        `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="T" sheetId="1"/></sheets></workbook>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="2"><c r="C2" t="e"><f>="x"</f><v>#NAME?</v></c></row></sheetData></worksheet>`,
      ),
    });
    expect(() => readXlsx(zip)).toThrow(XlsxCellError);
    expect(() => readXlsx(zip)).toThrow(/cell C2.*#NAME\?/);
  });

  it("rejects non-xlsx input", () => {
    expect(() => readXlsx(strToU8("not a zip"))).toThrow(/not an \.xlsx/);
  });

  it("writes a workbook with the parts Excel requires", () => {
    const files = unzipSync(buildXlsx([{ name: "One", rows: [["a"]] }]));
    expect(Object.keys(files).sort()).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "xl/_rels/workbook.xml.rels",
      "xl/styles.xml",
      "xl/workbook.xml",
      "xl/worksheets/sheet1.xml",
    ]);
    expect(strFromU8(files["xl/workbook.xml"] as Uint8Array)).toContain('name="One"');
  });
});

describe("DMN decision table ↔ Excel", () => {
  it("exports the table layout", async () => {
    const { defs } = await load();
    const sheet = decisionTableToSheet(decisionOf(defs));
    expect(sheet?.name).toBe("Risk Decision");
    expect(sheet?.rows.slice(0, 4)).toEqual([
      ["Decision ID", "riskDecision", "", "", "", ""],
      ["Decision name", "Risk Decision", "", "", "", ""],
      ["Hit policy", "COLLECT", "", "", "", ""],
      ["Aggregation", "SUM", "", "", "", ""],
    ]);
    expect(sheet?.rows.slice(5)).toEqual([
      ["Column", "input", "input", "output", "output", "annotation"],
      ["Label", "Score", "Income", "Points", "Band", "Annotation"],
      ["Expression / name", "score", "income", "points", "band", ""],
      ["Type", "number", "number", "number", "string", ""],
      ["Allowed values", "", "", "", "", ""],
      ["1", ">= 80", "${income >= 50000}", "10", '"prime"', ""],
      ["2", "< 80", "-", "5", '"standard"', ""],
    ]);
  });

  it("export → xlsx → import is a no-op on the XML", async () => {
    const { moddle, defs } = await load();
    const before = (await moddle.toXML(defs, { format: true })).xml;
    const sheets = readXlsx(buildXlsx([decisionTableToSheet(decisionOf(defs))]));
    const res = applySheetToDecision(decisionOf(defs), sheets, (t, a) => moddle.create(t, a));
    expect(res).toEqual({ sheet: "Risk Decision", warnings: [] });
    const after = (await moddle.toXML(defs, { format: true })).xml;
    expect(after).toBe(before);
  });

  it("imports edited rules, columns, hit policy and keeps the rest of the model", async () => {
    const { moddle, defs } = await load();
    const rows = decisionTableToSheet(decisionOf(defs)).rows.map((r) => [...r]);
    rows[2] = ["Hit policy", "first"];
    rows[3] = ["Aggregation", ""];
    // add a third input column before the outputs
    for (const [i, v] of [
      [5, "input"],
      [6, "Age"],
      [7, "age"],
      [8, "number"],
      [9, ""],
      [10, ">= 18"],
      [11, "-"],
    ] as const) {
      rows[i]?.splice(3, 0, v);
    }
    rows.push(["", "", "", "", "", "", ""]); // blank rows are ignored
    rows.push(["3", ">= 0", "-", "< 18", "0", '"minor"', "young"]);

    const sheets = readXlsx(buildXlsx([{ name: "edited", rows }]));
    applySheetToDecision(decisionOf(defs), sheets, (t, a) => moddle.create(t, a));
    const xml = (await moddle.toXML(defs, { format: true })).xml;
    const { rootElement } = await new DmnModdle().fromXML(xml);
    const table = tableOf(rootElement);

    expect(table.hitPolicy).toBe("FIRST");
    expect(table.aggregation).toBeUndefined();
    expect(table.input.map((i: AnyBo) => i.inputExpression.text)).toEqual([
      "score",
      "income",
      "age",
    ]);
    // existing ids reused by position, new ones generated
    expect(table.input[0].id).toBe("i_score");
    expect(table.input[2].id).toMatch(/^InputClause_/);
    expect(table.rule).toHaveLength(3);
    expect(table.rule[2].inputEntry.map((e: AnyBo) => e.text)).toEqual([">= 0", "-", "< 18"]);
    expect(table.rule[2].outputEntry.map((e: AnyBo) => e.text)).toEqual(["0", '"minor"']);
    expect(table.rule[2].description).toBe("young");
    // untouched parts survive
    expect(xml).toContain("custom:meta");
    expect(xml).toContain('dmnElementRef="riskDecision"');
    expect(xml).toContain('href="#iScore"');
  });

  it("imports a single sheet into the selected table even when its decision id differs", async () => {
    const { moddle, defs } = await load();
    const rows = decisionTableToSheet(decisionOf(defs)).rows;
    const sheet = { name: "x", rows: [["Decision ID", "other"], ...rows.slice(1)] };
    const res = applySheetToDecision(decisionOf(defs), [sheet], (t, a) => moddle.create(t, a));
    expect(res.sheet).toBe("x");
    expect(res.warnings[0]).toMatch(/belongs to decision "other"; imported into "riskDecision"/);
  });

  it("rejects invalid sheets with a readable message", () => {
    const base = [
      ["Hit policy", "UNIQUE"],
      ["Column", "input", "output"],
      ["Expression / name", "a", "b"],
    ];
    const parse = (rows: string[][]) => () => parseDecisionSheet({ name: "S", rows });
    expect(parse([["Hit policy", "SOMETIMES"], ...base.slice(1)])).toThrow(/unknown hit policy/);
    expect(parse([...base.slice(0, 1), ["Column", "input", "foo"], base[2] ?? []])).toThrow(
      /must be input, output or annotation/,
    );
    expect(parse([...base.slice(0, 1), ["Column", "input", "input"], base[2] ?? []])).toThrow(
      /at least one output/,
    );
    expect(parse([...base.slice(0, 2), ["Expression / name", "a", ""]])).toThrow(
      /needs a variable name/,
    );
    expect(parse([["Aggregation", "SUM"], ...base])).toThrow(
      /only allowed with hit policy COLLECT/,
    );
    expect(parseDecisionSheet({ name: "notes", rows: [["hello"]] })).toBeNull();
  });

  it("throws when the workbook has no decision-table sheet", async () => {
    const { moddle, defs } = await load();
    expect(() =>
      applySheetToDecision(decisionOf(defs), [{ name: "n", rows: [["x"]] }], (t, a) =>
        moddle.create(t, a),
      ),
    ).toThrow(/No decision-table sheet/);
  });

  it("picks the sheet matching the selected decision from a multi-sheet workbook", async () => {
    const { moddle, defs } = await load();
    const rows = decisionTableToSheet(decisionOf(defs)).rows;
    const other = {
      name: "other",
      rows: [
        ["Decision ID", "otherDecision"],
        ...rows.slice(1, 5),
        ...rows.slice(5).map((r) => r.map((c) => (c === "10" ? "99" : c))),
      ],
    };
    const mine = { name: "mine", rows };
    const create = (t: string, a?: Record<string, unknown>) => moddle.create(t, a);
    expect(applySheetToDecision(decisionOf(defs), [other, mine], create).sheet).toBe("mine");
    expect(tableOf(defs).rule[0].outputEntry[0].text).toBe("10");
    const stranger = { name: "s2", rows: [["Decision ID", "third"], ...rows.slice(1)] };
    expect(() => applySheetToDecision(decisionOf(defs), [other, stranger], create)).toThrow(
      /2 decision-table sheets, none with decision id "riskDecision"/,
    );
  });
});
