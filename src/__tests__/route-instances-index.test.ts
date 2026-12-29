// SPDX-License-Identifier: Apache-2.0

/**
 * Unit suite for the `/instances` route loader (Story 10.1 + advanced
 * server-side filtering).
 *
 * Per Pattern P-009 the engine is mocked at the HTTP layer (window.fetch):
 * every assertion is made against the OUTGOING request — URL, method and the
 * JSON body that Flowable receives — so a filter that would not reach the
 * engine fails here.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowableHistoricActivity } from "../api";
import { api } from "../api";
import { resetEngineCapabilitiesCache } from "../lib/filters/engine-capabilities";
import {
  clearFilterSessions,
  clearListViews,
  updateFilterSession,
} from "../lib/filters/filter-store";
import { FilterValidationError } from "../lib/filters/list-search";
import { emptyInstanceFilters, type InstanceFilters } from "../lib/filters/query-builders";
import { groupActivitiesByInstance, loadProcessInstances } from "../routes/instances/index";

const BASE = "http://engine.test/flowable-rest/service";
let engineVersion = "7.2.0";
let fetchMock: ReturnType<typeof vi.fn>;

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
const page = (total = 0) => ({ data: [], total, start: 0, size: 50, sort: "x", order: "desc" });

const calls = () =>
  fetchMock.mock.calls.map(([url, init]) => ({
    url: String(url),
    method: (init as RequestInit | undefined)?.method ?? "GET",
    body: (init as RequestInit | undefined)?.body
      ? JSON.parse(String((init as RequestInit).body))
      : undefined,
    signal: (init as RequestInit | undefined)?.signal,
  }));
const queryCalls = () => calls().filter((c) => c.url.includes("/query/"));

const applyFilters = (patch: Partial<InstanceFilters>) =>
  updateFilterSession("instances", emptyInstanceFilters, (s) => ({
    ...s,
    applied: { ...emptyInstanceFilters(), ...patch },
  }));

beforeEach(() => {
  engineVersion = "7.2.0";
  api.setConfig({ baseUrl: BASE, username: "rest-admin", password: "test", tenantId: "" });
  resetEngineCapabilitiesCache();
  clearFilterSessions();
  clearListViews();
  fetchMock = vi.fn(async (url: string) => {
    if (url.endsWith("/management/engine"))
      return json({ name: "default", version: engineVersion });
    if (url.includes("/history/historic-activity-instances")) return json(page());
    if (url.includes("/query/")) return json(page(3));
    return new Response("not mocked", { status: 500 });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  api.setConfig({ tenantId: "" });
});

describe("/instances route loader", () => {
  it("POSTs /query/process-instances with paging + default sort (size 50, startTime desc)", async () => {
    const data = await loadProcessInstances();
    expect(queryCalls()).toEqual([
      expect.objectContaining({
        url: `${BASE}/query/process-instances`,
        method: "POST",
        body: { start: 0, size: 50, sort: "startTime", order: "desc" },
      }),
    ]);
    expect(data.instances.total).toBe(3);
    expect(data.target).toBe("runtime-process");
  });

  it("OMITS tenantId when cfg.tenantId is empty, PASSES it when set", async () => {
    await loadProcessInstances();
    expect(queryCalls()[0]?.body).not.toHaveProperty("tenantId");
    api.setConfig({ tenantId: "acme" });
    await loadProcessInstances();
    expect(queryCalls()[1]?.body.tenantId).toBe("acme");
  });

  const activityCalls = () =>
    calls().filter((c) => c.url.includes("/history/historic-activity-instances"));
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}` }));
  const stubRows = (data: object[], activity: () => Promise<Response>) => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/management/engine")) return json({ version: engineVersion });
      if (url.includes("/history/historic-activity-instances")) return activity();
      return json({ ...page(data.length), data });
    });
  };
  const emptyActivities = async () => json(page());

  it("fetches activities once per RUNNING row of the page, none for ended rows", async () => {
    stubRows(
      [{ id: "p1" }, { id: "p2", endTime: "2026-01-01T00:00:00Z" }, { id: "p3" }],
      emptyActivities,
    );
    await loadProcessInstances();
    const urls = activityCalls().map((c) => new URL(c.url));
    expect(urls.map((u) => u.searchParams.get("processInstanceId"))).toEqual(["p1", "p3"]);
    for (const u of urls) {
      expect(u.searchParams.get("finished")).toBe("false");
      expect(u.searchParams.get("size")).toBe("100");
      expect(u.searchParams.get("sort")).toBe("startTime");
    }
  });

  it("makes no activity request for an empty page", async () => {
    await loadProcessInstances();
    expect(activityCalls()).toEqual([]);
  });

  it("collects the activities of every row", async () => {
    let n = 0;
    stubRows(rows(2), async () => json({ ...page(1), data: [{ id: `a${n++}` }] }));
    const data = await loadProcessInstances();
    expect(data.activeActivities.map((a) => a.id).sort()).toEqual(["a0", "a1"]);
  });

  it("forwards the signal to every activity request, at most 6 in flight", async () => {
    let inFlight = 0;
    let peak = 0;
    stubRows(rows(20), async () => {
      peak = Math.max(peak, ++inFlight);
      await new Promise((r) => setTimeout(r, 1));
      inFlight--;
      return json(page());
    });
    const ctrl = new AbortController();
    await loadProcessInstances({}, ctrl.signal);
    expect(activityCalls()).toHaveLength(20);
    expect(activityCalls().every((c) => c.signal === ctrl.signal)).toBe(true);
    expect(peak).toBe(6);
  });

  it("starts no new activity request once the signal is aborted", async () => {
    const ctrl = new AbortController();
    stubRows(rows(20), async () => {
      ctrl.abort();
      return json(page());
    });
    await expect(loadProcessInstances({}, ctrl.signal)).rejects.toThrow();
    expect(activityCalls().length).toBeLessThanOrEqual(6);
  });

  it("rejects when an activity request fails, and stops requesting", async () => {
    stubRows(rows(20), async () => new Response("boom", { status: 500 }));
    await expect(loadProcessInstances()).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 10));
    expect(activityCalls().length).toBeLessThanOrEqual(6);
  });

  it("sends every applied filter to the engine (business key, definition key, variables)", async () => {
    applyFilters({
      businessKey: "123456",
      processDefinitionKey: "transportProcess",
      variables: [
        {
          id: "a",
          scope: "process",
          name: "companyId",
          operator: "equals",
          type: "integer",
          value: "34",
        },
        {
          id: "b",
          scope: "process",
          name: "approved",
          operator: "equals",
          type: "boolean",
          value: "false",
        },
      ],
    });
    await loadProcessInstances();
    expect(queryCalls()[0]?.body).toEqual({
      start: 0,
      size: 50,
      sort: "startTime",
      order: "desc",
      processBusinessKey: "123456",
      processDefinitionKey: "transportProcess",
      variables: [
        { name: "companyId", operation: "equals", value: 34, type: "integer" },
        { name: "approved", operation: "equals", value: false, type: "boolean" },
      ],
    });
  });

  it("status Completed → POST /query/historic-process-instances with finished:true", async () => {
    applyFilters({ status: "completed", businessKey: "BK" });
    const data = await loadProcessInstances({ sort: "endTime" });
    const q = queryCalls()[0];
    expect(q?.url).toBe(`${BASE}/query/historic-process-instances`);
    expect(q?.body).toMatchObject({ finished: true, processBusinessKey: "BK", sort: "endTime" });
    expect(data.target).toBe("historic-process");
  });

  it("server-side pagination + sorting from the URL view", async () => {
    await loadProcessInstances({ page: 3, size: 25, sort: "businessKey", order: "asc" });
    expect(queryCalls()[0]?.body).toMatchObject({
      start: 50,
      size: 25,
      sort: "businessKey",
      order: "asc",
    });
  });

  it("forwards the loader AbortSignal to the query request", async () => {
    const ctrl = new AbortController();
    await loadProcessInstances({}, ctrl.signal);
    expect(queryCalls()[0]?.signal).toBe(ctrl.signal);
  });

  it("an unsupported filter is NOT sent: the loader throws with the reason (6.7 engine)", async () => {
    engineVersion = "6.7.3-SNAPSHOT";
    applyFilters({ processDefinitionName: "Trans%" });
    await expect(loadProcessInstances()).rejects.toBeInstanceOf(FilterValidationError);
    expect(queryCalls()).toEqual([]);
  });

  it("sort=businessKey on a 6.7 runtime query is rejected, not silently changed", async () => {
    engineVersion = "6.7.3-SNAPSHOT";
    await expect(loadProcessInstances({ sort: "businessKey" })).rejects.toThrow(/Business key/);
    expect(queryCalls()).toEqual([]);
  });

  it("asks the engine version once per connection", async () => {
    await loadProcessInstances();
    await loadProcessInstances({ page: 2 });
    expect(calls().filter((c) => c.url.endsWith("/management/engine"))).toHaveLength(1);
  });
});

describe("groupActivitiesByInstance helper", () => {
  const a = (id: string, pid?: string): FlowableHistoricActivity => ({
    id,
    activityId: id,
    activityType: "userTask",
    startTime: "2026-01-01T00:00:00Z",
    ...(pid ? { processInstanceId: pid } : {}),
  });

  it("returns an empty map for no activities", () => {
    expect(groupActivitiesByInstance([]).size).toBe(0);
  });

  it("buckets by processInstanceId, preserving order", () => {
    const m = groupActivitiesByInstance([a("1", "p1"), a("2", "p2"), a("3", "p1")]);
    expect(m.get("p1")?.map((x) => x.id)).toEqual(["1", "3"]);
    expect(m.get("p2")?.map((x) => x.id)).toEqual(["2"]);
  });

  it("drops activities without a processInstanceId", () => {
    expect(groupActivitiesByInstance([a("1")]).size).toBe(0);
  });
});
