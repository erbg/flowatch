// SPDX-License-Identifier: Apache-2.0

/** VariableFilterRow: date equality hint. */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { VariableCondition } from "../../../lib/filters/variables";
import { VariableFilterRow } from "../VariableFilterRow";

const row = (over: Partial<VariableCondition>) =>
  render(
    <VariableFilterRow
      index={0}
      condition={{
        id: "a",
        scope: "process",
        name: "due",
        operator: "equals",
        type: "date",
        value: "",
        ...over,
      }}
      target="runtime-process"
      onChange={() => {}}
      onRemove={() => {}}
    />,
  );

afterEach(cleanup);

describe("VariableFilterRow date hint", () => {
  it.each(["equals", "notEquals"] as const)("explains exact matching for %s", (operator) => {
    row({ operator });
    const hint = screen.getByText(/exact timestamp/);
    expect(screen.getByTestId("variable-value").getAttribute("aria-describedby")).toBe(hint.id);
  });

  it("gives the whole-day range for equals only", () => {
    row({ operator: "equals" });
    expect(screen.getByText(/use ≥ that day and < the next day/)).toBeTruthy();
    cleanup();
    row({ operator: "notEquals" });
    expect(screen.queryByText(/≥ that day/)).toBeNull();
    expect(screen.getByText(/not the whole day/)).toBeTruthy();
  });

  it.each([
    { operator: "greaterThan" as const },
    { type: "string" as const },
  ])("shows no hint for %o", (over) => {
    row(over);
    expect(screen.queryByText(/exact timestamp/)).toBeNull();
    expect(screen.getByTestId("variable-value").hasAttribute("aria-describedby")).toBe(false);
  });
});

describe("VariableFilterRow error hint", () => {
  const withError = (error: string | null) =>
    render(
      <VariableFilterRow
        index={0}
        condition={{
          id: "a",
          scope: "process",
          name: "due",
          operator: "equals",
          type: "date",
          value: "x",
        }}
        target="runtime-process"
        onChange={() => {}}
        onRemove={() => {}}
        error={error}
      />,
    );

  it("is not an alert and describes the controls that can cause it", () => {
    withError("Value is required");
    expect(screen.queryByRole("alert")).toBeNull();
    const hint = screen.getByText("Value is required");
    const ids = (testId: string) =>
      screen.getByTestId(testId).getAttribute("aria-describedby")?.split(" ") ?? [];
    for (const testId of ["variable-scope", "variable-name", "variable-operator"]) {
      expect(ids(testId)).toEqual([hint.id]);
    }
    expect(ids("variable-value")).toEqual([screen.getByText(/exact timestamp/).id, hint.id]);
  });

  it("leaves the controls undescribed without an error", () => {
    withError(null);
    for (const testId of ["variable-scope", "variable-name", "variable-operator"]) {
      expect(screen.getByTestId(testId).hasAttribute("aria-describedby")).toBe(false);
    }
  });
});
