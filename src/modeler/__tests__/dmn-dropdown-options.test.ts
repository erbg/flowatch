// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from "vitest";

vi.mock("dmn-js/lib/Modeler", () => ({ default: class {} }));

import type { FlowableDecision } from "../../api";
import { decisionDropdownOptions } from "../DmnModeler";

const d = (key: string, version: number, tenantId?: string): FlowableDecision => ({
  id: `${key}:${version}:${tenantId ?? ""}`,
  key,
  version,
  deploymentId: `dep-${key}-${version}`,
  ...(tenantId ? { tenantId } : {}),
});

const ids = (xs: FlowableDecision[]) => xs.map((x) => x.id);

describe("decisionDropdownOptions", () => {
  const list = [
    d("risk", 1),
    d("loan", 2),
    d("risk", 3),
    d("loan", 1),
    d("risk", 2),
    d("loan", 5, "t1"),
  ];

  it("shows only the latest version per key and tenant, sorted by key", () => {
    expect(ids(decisionDropdownOptions(list, false))).toEqual(["loan:2:", "loan:5:t1", "risk:3:"]);
  });

  it("keeps the loaded older version visible next to its latest", () => {
    expect(ids(decisionDropdownOptions(list, false, "risk:1:"))).toEqual([
      "loan:2:",
      "loan:5:t1",
      "risk:3:",
      "risk:1:",
    ]);
  });

  it("lists all versions grouped by key, newest first, when the flag is on", () => {
    expect(ids(decisionDropdownOptions(list, true))).toEqual([
      "loan:2:",
      "loan:1:",
      "loan:5:t1",
      "risk:3:",
      "risk:2:",
      "risk:1:",
    ]);
  });
});
