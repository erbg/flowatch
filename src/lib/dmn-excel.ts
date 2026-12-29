// SPDX-License-Identifier: Apache-2.0

/**
 * DMN decision table ↔ Excel sheet mapping.
 *
 * One workbook = one decision table (the one open in the modeler), one sheet. Layout (column A holds row labels; matching
 * on import is by label, case-insensitive, so operators may add blank rows):
 *
 *   Decision ID       | riskDecision
 *   Decision name     | Risk Decision
 *   Hit policy        | COLLECT
 *   Aggregation       | SUM
 *                     |
 *   Column            | input   | input   | output | output | annotation
 *   Label             | Score   | Income  | Points | Band   | Annotation
 *   Expression / name | score   | income  | points | band   |
 *   Type              | number  | number  | number | string |
 *   Allowed values    |         |         |        |        |
 *   1                 | >= 80   | ${...}  | 10     | "prime"| note
 *   2                 | < 80    | -       | 5      | "std"  |
 *
 * Inputs carry `inputExpression.text`; outputs carry the output `name` in the
 * "Expression / name" row. Rule cells are JUEL (Flowable), never FEEL — the
 * mapping copies text verbatim and never interprets it.
 *
 * Import replaces hit policy, aggregation, inputs, outputs and rules of the
 * selected decision table IN PLACE on a parsed definitions graph. Everything
 * else (DRD shapes, requirements, decision-level extensionElements) is kept.
 * Existing clause / rule ids are reused by position so a re-import of an
 * unchanged sheet yields an unchanged XML diff.
 */

import type { XlsxSheet, XlsxSheetInput } from "./xlsx";

// biome-ignore lint/suspicious/noExplicitAny: moddle BO graph is dynamic (ADR-001)
type Bo = any;
export type ModdleCreate = (type: string, attrs?: Record<string, unknown>) => Bo;

export const HIT_POLICIES = [
  "UNIQUE",
  "FIRST",
  "PRIORITY",
  "ANY",
  "COLLECT",
  "RULE ORDER",
  "OUTPUT ORDER",
] as const;
export const AGGREGATIONS = ["SUM", "COUNT", "MIN", "MAX"] as const;

const L = {
  id: "Decision ID",
  name: "Decision name",
  hitPolicy: "Hit policy",
  aggregation: "Aggregation",
  column: "Column",
  label: "Label",
  expression: "Expression / name",
  type: "Type",
  allowed: "Allowed values",
} as const;

const HEADER_LABELS = new Set(
  [L.label, L.expression, L.type, L.allowed].map((s) => s.toLowerCase()),
);

/** Rows above the first rule row in an exported sheet. */
const HEADER_ROW_COUNT = 10;

export const isTableDecision = (e: Bo): boolean =>
  e?.$type === "dmn:Decision" && e.decisionLogic?.$type === "dmn:DecisionTable";

/** The decision (with a decision table) by id in a definitions graph. */
export const findTableDecision = (definitions: Bo, id: string): Bo | undefined =>
  (definitions?.drgElement ?? []).find((e: Bo) => e.id === id && isTableDecision(e));

// ─── export ──────────────────────────────────────────────────────────

export function decisionTableToSheet(decision: Bo): XlsxSheetInput {
  if (!isTableDecision(decision)) throw new Error("The selected element is not a decision table");
  const table = decision.decisionLogic;
  const inputs: Bo[] = table.input ?? [];
  const outputs: Bo[] = table.output ?? [];
  const rules: Bo[] = table.rule ?? [];
  const cols = (fi: (i: Bo) => string, fo: (o: Bo) => string, fa: string) => [
    ...inputs.map((i) => fi(i) ?? ""),
    ...outputs.map((o) => fo(o) ?? ""),
    fa,
  ];
  const rows: string[][] = [
    [L.id, decision.id ?? ""],
    [L.name, decision.name ?? ""],
    [L.hitPolicy, table.hitPolicy ?? "UNIQUE"],
    [L.aggregation, table.aggregation ?? ""],
    [],
    [
      L.column,
      ...cols(
        () => "input",
        () => "output",
        "annotation",
      ),
    ],
    [
      L.label,
      ...cols(
        (i) => i.label,
        (o) => o.label,
        "Annotation",
      ),
    ],
    [
      L.expression,
      ...cols(
        (i) => i.inputExpression?.text,
        (o) => o.name,
        "",
      ),
    ],
    [
      L.type,
      ...cols(
        (i) => i.inputExpression?.typeRef,
        (o) => o.typeRef,
        "",
      ),
    ],
    [
      L.allowed,
      ...cols(
        (i) => i.inputValues?.text,
        (o) => o.outputValues?.text,
        "",
      ),
    ],
    ...rules.map((rule, n) => [
      String(n + 1),
      ...inputs.map((_, k) => rule.inputEntry?.[k]?.text ?? ""),
      ...outputs.map((_, k) => rule.outputEntry?.[k]?.text ?? ""),
      rule.description ?? "",
    ]),
  ];
  const width = 1 + inputs.length + outputs.length + 1;
  const padded = rows.map((r) => [...r, ...Array(Math.max(0, width - r.length)).fill("")]);
  const colWidths = [18, ...Array(width - 1).fill(22)];
  return {
    name: decision.name || decision.id || "Decision",
    rows: padded,
    headerRows: [5],
    boldColumns: [0],
    colWidths,
    freeze: { row: HEADER_ROW_COUNT, col: 1 },
  };
}

// ─── import ──────────────────────────────────────────────────────────

interface ParsedColumn {
  kind: "input" | "output" | "annotation";
  label: string;
  expression: string;
  type: string;
  allowed: string;
}

export interface ParsedDecisionSheet {
  sheet: string;
  decisionId: string;
  decisionName: string;
  hitPolicy: string;
  aggregation: string;
  columns: ParsedColumn[];
  rules: string[][];
}

const norm = (s: string | undefined) => (s ?? "").trim().toLowerCase();

/** Returns null when the sheet has no "Column" row (not a decision-table sheet). */
export function parseDecisionSheet(sheet: XlsxSheet): ParsedDecisionSheet | null {
  const { rows, name } = sheet;
  const colRow = rows.findIndex((r) => norm(r[0]) === norm(L.column));
  if (colRow < 0) return null;
  const meta = (label: string) =>
    rows
      .slice(0, colRow)
      .find((r) => norm(r[0]) === norm(label))?.[1]
      ?.trim() ?? "";

  const header = new Map<string, string[]>();
  let r = colRow + 1;
  for (; r < rows.length; r++) {
    const key = norm(rows[r]?.[0]);
    if (key === "" && (rows[r] ?? []).every((c) => c === "")) continue;
    if (!HEADER_LABELS.has(key)) break;
    header.set(key, rows[r] ?? []);
  }

  const kindRow = rows[colRow] ?? [];
  let lastCol = kindRow.length - 1;
  while (lastCol > 0 && norm(kindRow[lastCol]) === "") lastCol--;
  const columns: ParsedColumn[] = [];
  for (let c = 1; c <= lastCol; c++) {
    const kind = norm(kindRow[c]);
    if (kind !== "input" && kind !== "output" && kind !== "annotation") {
      throw new Error(
        `Sheet "${name}": column ${c + 1} of the "${L.column}" row must be input, output or annotation (found "${kindRow[c] ?? ""}")`,
      );
    }
    const cell = (label: string) => header.get(label.toLowerCase())?.[c]?.trim() ?? "";
    columns.push({
      kind,
      label: cell(L.label),
      expression: cell(L.expression),
      type: cell(L.type),
      allowed: cell(L.allowed),
    });
  }

  if (!columns.some((c) => c.kind === "output")) {
    throw new Error(`Sheet "${name}": a decision table needs at least one output column`);
  }
  if (columns.filter((c) => c.kind === "annotation").length > 1) {
    throw new Error(`Sheet "${name}": only one annotation column is allowed`);
  }
  const kinds = columns.map((c) => c.kind);
  const firstOutput = kinds.indexOf("output");
  if (kinds.slice(firstOutput).includes("input")) {
    throw new Error(`Sheet "${name}": input columns must come before output columns`);
  }
  columns.forEach((c, i) => {
    if (c.kind === "output" && c.expression === "") {
      throw new Error(
        `Sheet "${name}": output column ${i + 2} needs a variable name in the "${L.expression}" row`,
      );
    }
  });

  const hitPolicy = (meta(L.hitPolicy) || "UNIQUE").toUpperCase().replace(/[_\s]+/g, " ");
  if (!(HIT_POLICIES as readonly string[]).includes(hitPolicy)) {
    throw new Error(
      `Sheet "${name}": unknown hit policy "${meta(L.hitPolicy)}" (allowed: ${HIT_POLICIES.join(", ")})`,
    );
  }
  const aggregation = meta(L.aggregation).toUpperCase();
  if (aggregation && !(AGGREGATIONS as readonly string[]).includes(aggregation)) {
    throw new Error(
      `Sheet "${name}": unknown aggregation "${aggregation}" (allowed: ${AGGREGATIONS.join(", ")})`,
    );
  }
  if (aggregation && hitPolicy !== "COLLECT") {
    throw new Error(`Sheet "${name}": aggregation is only allowed with hit policy COLLECT`);
  }

  const rules: string[][] = [];
  for (; r < rows.length; r++) {
    const cells = columns.map((_, i) => (rows[r]?.[i + 1] ?? "").trim());
    if (cells.every((c) => c === "")) continue;
    rules.push(cells);
  }

  return {
    sheet: name,
    decisionId: meta(L.id),
    decisionName: meta(L.name),
    hitPolicy,
    aggregation,
    columns,
    rules,
  };
}

function idFactory(table: Bo) {
  const used = new Set<string>();
  const walk = (bo: Bo) => {
    if (bo?.id) used.add(bo.id);
  };
  for (const i of table.input ?? []) {
    walk(i);
    walk(i.inputExpression);
    walk(i.inputValues);
  }
  for (const o of table.output ?? []) {
    walk(o);
    walk(o.outputValues);
  }
  for (const rule of table.rule ?? []) {
    walk(rule);
    for (const e of [...(rule.inputEntry ?? []), ...(rule.outputEntry ?? [])]) walk(e);
  }
  return {
    reuse(id: string | undefined, prefix: string): string {
      return id ?? this.fresh(prefix);
    },
    fresh(prefix: string): string {
      let id: string;
      do {
        id = `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
      } while (used.has(id));
      used.add(id);
      return id;
    },
  };
}

function applyToTable(decision: Bo, parsed: ParsedDecisionSheet, create: ModdleCreate): void {
  const table = decision.decisionLogic;
  const ids = idFactory(table);
  const oldInputs: Bo[] = table.input ?? [];
  const oldOutputs: Bo[] = table.output ?? [];
  const oldRules: Bo[] = table.rule ?? [];
  const inCols = parsed.columns.filter((c) => c.kind === "input");
  const outCols = parsed.columns.filter((c) => c.kind === "output");
  const annIdx = parsed.columns.findIndex((c) => c.kind === "annotation");
  const opt = (s: string) => (s === "" ? undefined : s);
  const withParent = (bo: Bo, parent: Bo) => {
    bo.$parent = parent;
    return bo;
  };

  const inputs = inCols.map((c, k) => {
    const old = oldInputs[k];
    const clause = create("dmn:InputClause", {
      id: ids.reuse(old?.id, "InputClause"),
      label: opt(c.label),
    });
    clause.inputExpression = withParent(
      create("dmn:LiteralExpression", {
        id: ids.reuse(old?.inputExpression?.id, "LiteralExpression"),
        typeRef: opt(c.type),
        text: c.expression,
      }),
      clause,
    );
    if (c.allowed) {
      clause.inputValues = withParent(
        create("dmn:UnaryTests", {
          id: ids.reuse(old?.inputValues?.id, "UnaryTests"),
          text: c.allowed,
        }),
        clause,
      );
    }
    return withParent(clause, table);
  });

  const outputs = outCols.map((c, k) => {
    const old = oldOutputs[k];
    const clause = create("dmn:OutputClause", {
      id: ids.reuse(old?.id, "OutputClause"),
      label: opt(c.label),
      name: c.expression,
      typeRef: opt(c.type),
    });
    if (c.allowed) {
      clause.outputValues = withParent(
        create("dmn:UnaryTests", {
          id: ids.reuse(old?.outputValues?.id, "UnaryTests"),
          text: c.allowed,
        }),
        clause,
      );
    }
    return withParent(clause, table);
  });

  const rules = parsed.rules.map((cells, n) => {
    const old = oldRules[n];
    const rule = create("dmn:DecisionRule", {
      id: ids.reuse(old?.id, "DecisionRule"),
      description: annIdx >= 0 ? opt(cells[annIdx] ?? "") : undefined,
    });
    let ik = 0;
    let ok = 0;
    rule.inputEntry = [];
    rule.outputEntry = [];
    parsed.columns.forEach((col, i) => {
      const text = cells[i] ?? "";
      if (col.kind === "input") {
        const oldEntry = old?.inputEntry?.[ik++];
        rule.inputEntry.push(
          withParent(
            create("dmn:UnaryTests", {
              id: ids.reuse(oldEntry?.id, "UnaryTests"),
              text,
            }),
            rule,
          ),
        );
      } else if (col.kind === "output") {
        const oldEntry = old?.outputEntry?.[ok++];
        rule.outputEntry.push(
          withParent(
            create("dmn:LiteralExpression", {
              id: ids.reuse(oldEntry?.id, "LiteralExpression"),
              text,
            }),
            rule,
          ),
        );
      }
    });
    return withParent(rule, table);
  });

  table.hitPolicy = parsed.hitPolicy;
  table.aggregation = parsed.aggregation || undefined;
  table.input = inputs;
  table.output = outputs;
  table.rule = rules;
  if (parsed.decisionName) decision.name = parsed.decisionName;
}

export interface ApplyResult {
  /** Name of the sheet that was imported. */
  sheet: string;
  warnings: string[];
}

/**
 * Apply ONE decision-table sheet of the workbook to `decision` (mutated in
 * place). Sheet choice: the one whose "Decision ID" matches the decision;
 * otherwise the only decision-table sheet (with a warning when its id
 * differs). Throws when the workbook has no usable sheet or several sheets
 * none of which matches.
 */
export function applySheetToDecision(
  decision: Bo,
  sheets: XlsxSheet[],
  create: ModdleCreate,
): ApplyResult {
  if (!isTableDecision(decision)) throw new Error("The selected element is not a decision table");
  const parsed: ParsedDecisionSheet[] = [];
  for (const s of sheets) {
    const p = parseDecisionSheet(s);
    if (p) parsed.push(p);
  }
  if (parsed.length === 0) {
    throw new Error(
      "No decision-table sheet found. Export the decision table first and use that file as the template.",
    );
  }
  const warnings: string[] = [];
  let chosen = parsed.find((p) => p.decisionId === decision.id);
  if (!chosen) {
    if (parsed.length > 1) {
      throw new Error(
        `The workbook has ${parsed.length} decision-table sheets, none with decision id "${decision.id}"`,
      );
    }
    chosen = parsed[0] as ParsedDecisionSheet;
    if (chosen.decisionId) {
      warnings.push(
        `Sheet "${chosen.sheet}" belongs to decision "${chosen.decisionId}"; imported into "${decision.id}"`,
      );
    }
  }
  applyToTable(decision, chosen, create);
  return { sheet: chosen.sheet, warnings };
}
