// SPDX-License-Identifier: Apache-2.0
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Story 40.9 (Pattern P-008): the community components style through CSS classes only.
const SRC = join(__dirname, "..");
const FILTERS = join("components", "filters");

const files = [
  // The whole folder and its subfolders, so a new filter component is covered from day one.
  ...readdirSync(join(SRC, FILTERS), { recursive: true, encoding: "utf-8" })
    .filter((f) => f.endsWith(".tsx") && !f.includes("__tests__"))
    .map((f) => join(FILTERS, f)),
  join("components", "InstanceJobsPanel.tsx"),
  join("components", "InstanceTasksPanel.tsx"),
  join("components", "TaskIdentityLinksPanel.tsx"),
  join("lib", "migrate-instance-modal.tsx"),
];

describe("no inline styles in the community components (Story 40.9)", () => {
  it.each(files)("%s has no inline style", (file) => {
    const source = readFileSync(join(SRC, file), "utf-8");
    // `style=`, `style = ` and a `style:` key in spread or createElement props.
    expect(source.match(/\bstyle\s*[=:]/g) ?? []).toEqual([]);
  });
});
