// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// adminGate fires an early unlock from window.location.search at module
// evaluation and keeps module-level state — reset modules per test so
// every test starts with a freshly booted door.
describe("adminGate client", () => {
  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const loadModule = () => import("../adminGate");

  it("unlock: stores the returned gate token in localStorage", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, gateToken: "tok-unlock" }), {
          status: 200,
        })
      )
    );
    const gate = await loadModule();
    const ok = await gate.ensureAdminGateUnlocked("some-month-key");
    expect(ok).toBe(true);
    expect(window.localStorage.getItem("admin_gate_token")).toBe("tok-unlock");
  });

  it("status 200 with gateToken: sliding renewal refreshes localStorage", async () => {
    window.localStorage.setItem("admin_gate_token", "stale");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, gateToken: "fresh" }), {
          status: 200,
        })
      )
    );
    const gate = await loadModule();
    const ok = await gate.ensureAdminGateUnlocked();
    expect(ok).toBe(true);
    expect(window.localStorage.getItem("admin_gate_token")).toBe("fresh");
  });

  it("status 401: the stale token is dropped", async () => {
    window.localStorage.setItem("admin_gate_token", "stale");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(JSON.stringify({}), { status: 401 }))
    );
    const gate = await loadModule();
    const ok = await gate.ensureAdminGateUnlocked();
    expect(ok).toBe(false);
    expect(window.localStorage.getItem("admin_gate_token")).toBeNull();
  });

  it("network failure: treated as locked, nothing thrown", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    const gate = await loadModule();
    await expect(gate.ensureAdminGateUnlocked()).resolves.toBe(false);
    expect(window.localStorage.getItem("admin_gate_token")).toBeNull();
  });
});
