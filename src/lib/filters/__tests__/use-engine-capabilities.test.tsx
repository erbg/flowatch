// SPDX-License-Identifier: Apache-2.0

/**
 * useEngineCapabilities: conservative baseline until the engine version is
 * known, then the capabilities of the connected engine.
 */

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../../api";
import {
  capabilitiesFor,
  loadEngineCapabilities,
  resetEngineCapabilitiesCache,
} from "../engine-capabilities";
import { useEngineCapabilities } from "../use-engine-capabilities";

beforeEach(() => {
  resetEngineCapabilitiesCache();
  api.setConfig({
    baseUrl: "http://localhost:8080/flowable-rest/service",
    username: "rest-admin",
    // gitguardian:ignore - test fixture, not a real secret
    password: "test",
    tenantId: "",
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useEngineCapabilities", () => {
  it("returns the baseline first, then the engine's capabilities", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ name: "Flowable", version: "7.2.0" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );
    const { result } = renderHook(() => useEngineCapabilities());
    expect(result.current).toEqual(capabilitiesFor(null));
    await waitFor(() => expect(result.current.version).toBe("7.2.0"));
  });

  it("keeps the baseline and reports the error when the engine cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("network down");
      }),
    );
    const { result } = renderHook(() => useEngineCapabilities());
    await waitFor(() => expect(result.current.detectionError).toContain("network down"));
    expect(result.current).toEqual({
      ...capabilitiesFor(null),
      detectionError: result.current.detectionError,
    });
  });

  it("reports an HTTP 401 as a detection error", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("Unauthorized", { status: 401 })),
    );
    const { result } = renderHook(() => useEngineCapabilities());
    await waitFor(() => expect(result.current.detectionError).toBe("Unauthorized"));
    expect(result.current.version).toBeNull();
  });

  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });

  it("follows a later check made by a list load, without a remount", async () => {
    const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useEngineCapabilities());
    await waitFor(() => expect(result.current.detectionError).toBe("down"));
    fetchMock.mockImplementation(async () => json({ version: "7.2.0" }));
    await act(async () => {
      await loadEngineCapabilities();
    });
    expect(result.current).toEqual(capabilitiesFor("7.2.0"));
  });

  it("lets a newer check win over an older one that resolves later", async () => {
    let failOlder: (r: Response) => void = () => {};
    const fetchMock = vi.fn(() => new Promise<Response>((r) => (failOlder = r)));
    vi.stubGlobal("fetch", fetchMock);
    const older = loadEngineCapabilities();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    window.dispatchEvent(new CustomEvent("conn:config-changed"));
    fetchMock.mockImplementation(async () => json({ version: "7.2.0" }));
    const { result } = renderHook(() => useEngineCapabilities());
    await waitFor(() => expect(result.current.version).toBe("7.2.0"));
    await act(async () => {
      failOlder(new Response("late failure", { status: 503 }));
      await older;
    });
    expect(result.current.version).toBe("7.2.0");
  });

  it.each([
    ["no version", { name: "Flowable" }, /contains no version/],
    ["an unusable version", { version: "latest" }, /unrecognised engine version "latest"/],
  ])("treats a 200 with %s as a failed check, and retries", async (_, body, message) => {
    const fetchMock = vi.fn(async () => json(body));
    vi.stubGlobal("fetch", fetchMock);
    expect((await loadEngineCapabilities()).detectionError).toMatch(message);
    await loadEngineCapabilities();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
