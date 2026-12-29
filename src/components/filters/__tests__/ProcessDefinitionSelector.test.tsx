// SPDX-License-Identifier: Apache-2.0

/**
 * ProcessDefinitionSelector: client-side narrowing up to 500 definitions,
 * server-side search above. Pattern P-009: the engine is mocked at window.fetch.
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../../api";
import { ProcessDefinitionSelector } from "../ProcessDefinitionSelector";

const def = (key: string, version = 1) => ({
  id: `${key}:${version}`,
  key,
  name: `${key} name`,
  version,
});

let total = 2;
let searchReply: (url: URL) => Response | Promise<Response>;
let listReply: () => Response | Promise<Response>;
let fetchMock: ReturnType<typeof vi.fn>;
const onChange = vi.fn();

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const urls = () => fetchMock.mock.calls.map(([u]) => new URL(String(u)));
const searches = () =>
  urls().filter((u) => u.searchParams.has("nameLikeIgnoreCase") || u.searchParams.has("keyLike"));

const announcer = () => screen.getByTestId("definition-announcer");
/** The visible messages; the announcer repeats the same text. */
const status = () => within(screen.getByTestId("definition-status"));

const renderPicker = () =>
  render(
    <ProcessDefinitionSelector
      id="d"
      value={{ key: "", id: "" }}
      onChange={onChange}
      tenantId="acme"
    />,
  );
const openPicker = async () => {
  renderPicker();
  fireEvent.click(screen.getByTestId("definition-selector"));
  await screen.findByText("alpha name — all versions");
};
const expectOnlyOptions = () => {
  for (const child of screen.getByRole("listbox").children) {
    expect(child.getAttribute("role")).toBe("option");
  }
};
const type = (value: string) =>
  fireEvent.change(screen.getByTestId("definition-search"), { target: { value } });

beforeEach(() => {
  total = 2;
  searchReply = (u) => {
    const data = u.searchParams.has("keyLike")
      ? [def("zulu"), def("mike")]
      : [def("mike"), def("bravo")];
    return json({ data, total: data.length });
  };
  listReply = () => json({ data: [def("alpha"), def("beta")], total });
  api.setConfig({
    baseUrl: "http://engine.test/flowable-rest/service",
    username: "rest-admin",
    // gitguardian:ignore - test fixture, not a real secret
    password: "test",
  });
  fetchMock = vi.fn(async (raw: string) => {
    const url = new URL(raw);
    if (url.searchParams.has("nameLikeIgnoreCase") || url.searchParams.has("keyLike")) {
      return searchReply(url);
    }
    return listReply();
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  onChange.mockReset();
  vi.unstubAllGlobals();
});

describe("ProcessDefinitionSelector", () => {
  it("narrows locally at 500 definitions or fewer, without a search request", async () => {
    total = 500;
    await openPicker();
    type("beta");
    expect(screen.queryByText("alpha name — all versions")).toBeNull();
    expect(screen.getByText("beta name — all versions")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 350));
    expect(searches()).toEqual([]);
  });

  it("above 500, searches by name and by key, merged and de-duplicated", async () => {
    total = 900;
    await openPicker();
    type("i");
    expect(announcer().textContent).toBe("Searching…");
    expect(screen.getByRole("listbox").getAttribute("aria-busy")).toBe("true");
    expectOnlyOptions();
    await screen.findByText("zulu name — all versions");
    expect(screen.getAllByTestId("definition-option-key").map((o) => o.textContent)).toEqual([
      "bravo name — all versionsbravo",
      "mike name — all versionsmike",
      "zulu name — all versionszulu",
    ]);
    const [byName, byKey] = searches();
    expect(byName?.searchParams.get("nameLikeIgnoreCase")).toBe("%i%");
    expect(byKey?.searchParams.get("keyLike")).toBe("%i%");
    for (const u of [byName, byKey]) {
      expect(u?.searchParams.get("size")).toBe("500");
      expect(u?.searchParams.get("sort")).toBe("key");
      expect(u?.searchParams.get("tenantId")).toBe("acme");
    }
  });

  it("debounces, and Enter selects from the server results", async () => {
    total = 900;
    await openPicker();
    type("b");
    type("br");
    await screen.findByText("bravo name — all versions");
    expect(searches()).toHaveLength(2);
    fireEvent.keyDown(screen.getByTestId("definition-search"), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ key: "bravo", id: "" });
  });

  it("asks to refine when a response is truncated", async () => {
    total = 900;
    searchReply = () => json({ data: [def("mike")], total: 700 });
    await openPicker();
    type("m");
    await status().findByText(/refine the search/);
    expect(announcer().textContent).toContain("refine the search");
    expect(screen.getByRole("listbox").hasAttribute("aria-busy")).toBe(false);
    expectOnlyOptions();
  });

  it("shows the search error and restores the initial list when emptied", async () => {
    total = 900;
    searchReply = () => new Response("boom", { status: 500 });
    await openPicker();
    type("x");
    await waitFor(() => expect(announcer().textContent).toContain("boom"));
    expectOnlyOptions();
    expect(status().queryByText("No matching definitions")).toBeNull();
    type("");
    expect(screen.getByText("alpha name — all versions")).toBeTruthy();
    expect(status().getByText(/type to search them all/)).toBeTruthy();
  });

  it("drops an older search that resolves after a newer one", async () => {
    total = 900;
    const older: Array<(r: Response) => void> = [];
    searchReply = (u) => {
      const q = u.searchParams.get("nameLikeIgnoreCase") ?? u.searchParams.get("keyLike");
      return q === "%o%"
        ? new Promise<Response>((r) => older.push(r))
        : json({ data: [def("newer")], total: 1 });
    };
    await openPicker();
    type("o");
    await waitFor(() => expect(older).toHaveLength(2));
    type("n");
    await screen.findByText("newer name — all versions");
    for (const reply of older) reply(json({ data: [def("older")], total: 1 }));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText("older name — all versions")).toBeNull();
    expect(screen.getByText("newer name — all versions")).toBeTruthy();
  });

  it("does not keep a failed list reload above the search results", async () => {
    total = 900;
    await openPicker();
    fireEvent.keyDown(screen.getByTestId("definition-search"), { key: "Escape" });
    listReply = () => new Response("reload failed", { status: 500 });
    fireEvent.click(screen.getByTestId("definition-selector"));
    await status().findByText("reload failed");
    type("i");
    await screen.findByText("zulu name — all versions");
    expect(status().queryByText("reload failed")).toBeNull();
  });

  it("says that keys are case-sensitive when a server search finds nothing", async () => {
    total = 900;
    searchReply = () => json({ data: [], total: 0 });
    await openPicker();
    type("ALPHA");
    await status().findByText("No matching definitions (keys are case-sensitive)");
    expect(announcer().textContent).toContain("No matching definitions");
    expectOnlyOptions();
  });

  it("announces from a region that is mounted before the popup opens", async () => {
    total = 900;
    let reply: (r: Response) => void = () => {};
    listReply = () => new Promise<Response>((r) => (reply = r));
    renderPicker();
    const region = announcer();
    expect(region.getAttribute("role")).toBe("status");
    expect(region.textContent).toBe("");

    fireEvent.click(screen.getByTestId("definition-selector"));
    expect(announcer()).toBe(region);
    expect(region.textContent).toBe("Loading…");
    expect(status().getByText("Loading…")).toBeTruthy();
    // One live region only: the visible copy must not be announced as well.
    expect(screen.getAllByRole("status")).toEqual([region]);
    expectOnlyOptions();

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    reply(json({ data: [def("alpha")], total }));
    await screen.findByText("alpha name — all versions");
    expect(region.textContent).toContain("Showing the first 1 of 900");
    expectOnlyOptions();

    fireEvent.keyDown(screen.getByTestId("definition-search"), { key: "Escape" });
    expect(region.textContent).toBe("");
  });

  it("keeps a failed initial load out of the listbox", async () => {
    listReply = () => new Response("list failed", { status: 500 });
    renderPicker();
    fireEvent.click(screen.getByTestId("definition-selector"));
    await status().findByText("list failed");
    expect(announcer().textContent).toBe("list failed");
    expectOnlyOptions();
  });
});
