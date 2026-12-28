// SPDX-License-Identifier: Apache-2.0

/** Story 40.8 — ARIA contract of the shared advanced-filter panel. */

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FilterIssue } from "../../../lib/filters/query-builders";
import { AdvancedFilterPanel, type AdvancedFilterPanelProps } from "../AdvancedFilterPanel";

const panel = (over: Partial<AdvancedFilterPanelProps> = {}) => (
  <AdvancedFilterPanel
    idPrefix="x"
    open
    onOpenChange={vi.fn()}
    advancedOpen={false}
    onAdvancedOpenChange={vi.fn()}
    chips={[]}
    onRemoveChip={vi.fn()}
    total={0}
    issues={[]}
    dirty={false}
    onApply={vi.fn()}
    onReset={vi.fn()}
    quick={null}
    advanced={null}
    variables={null}
    {...over}
  />
);

const issue = (message: string): FilterIssue[] => [{ field: "f", message }];
const announcer = () => screen.getByTestId("filter-issues-announcer");
const tick = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AdvancedFilterPanel aria-controls", () => {
  it("is absent while the controlled node is not mounted", () => {
    const { rerender } = render(panel({ open: false }));
    expect(screen.getByTestId("filters-toggle").hasAttribute("aria-controls")).toBe(false);
    rerender(panel());
    expect(screen.getByTestId("advanced-toggle").hasAttribute("aria-controls")).toBe(false);
  });

  it("resolves to a mounted node when open", () => {
    render(panel({ advancedOpen: true }));
    for (const id of ["filters-toggle", "advanced-toggle"]) {
      const ref = screen.getByTestId(id).getAttribute("aria-controls") as string;
      expect(document.getElementById(ref)).not.toBeNull();
    }
  });
});

describe("AdvancedFilterPanel validation announcements", () => {
  it("shows issues at once, announces them politely after a pause", () => {
    vi.useFakeTimers();
    const { rerender } = render(panel());
    expect(announcer().getAttribute("role")).toBe("status");
    expect(announcer().textContent).toBe("");

    rerender(panel({ issues: issue('"a" is not a number') }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("filter-issues").textContent).toContain('"a" is not a number');
    expect(screen.getByTestId("filters-apply")).toHaveProperty("disabled", true);
    tick(600);
    rerender(panel({ issues: issue('"ab" is not a number') }));
    tick(600);
    expect(announcer().textContent).toBe("");
    // A new array with the same message must not restart the timer.
    rerender(panel({ issues: issue('"ab" is not a number') }));
    tick(400);
    expect(announcer().textContent).toBe('"ab" is not a number');

    rerender(panel());
    expect(announcer().textContent).toBe("");
  });

  it("separates messages with one full stop, whether or not they end with one", () => {
    vi.useFakeTimers();
    render(panel({ issues: [...issue("First."), { field: "g", message: "Second" }] }));
    tick(1000);
    expect(announcer().textContent).toBe("First. Second");
  });
});
