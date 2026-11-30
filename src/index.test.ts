import { afterEach, describe, expect, it, vi } from "vitest";
import { getToolPluginMetadata } from "openclaw/plugin-sdk/tool-plugin";
import entry, { filterEvents, resetClients, toPublicEvent } from "./index.js";
import { FamilyWallClient, FamilyWallError } from "./client.js";
import { normalizeLocalDateTime, toLocalWallTime } from "./dates.js";

type Call = { url: string; body: URLSearchParams; headers: Record<string, string> };

function ok(json: unknown, setCookie?: string): Response {
  const headers = new Headers({ "content-type": "application/json" });
  if (setCookie) headers.append("set-cookie", setCookie);
  return new Response(JSON.stringify(json), { status: 200, headers });
}

const wrap = (r: unknown) => ({ a00: { r: { r: r } } });

function fakeFamilyWall(overrides: Record<string, (call: Call, n: number) => Response> = {}) {
  const calls: Call[] = [];
  let logins = 0;
  const fetchImpl = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const call: Call = {
      url: String(url),
      body: new URLSearchParams(String(init?.body ?? "")),
      headers: init?.headers as Record<string, string>,
    };
    calls.push(call);
    const endpoint = call.url.split("/").pop()!;
    const n = calls.filter((c) => c.url.endsWith(`/${endpoint}`)).length;
    if (overrides[endpoint]) return overrides[endpoint](call, n);
    switch (endpoint) {
      case "log2in":
        logins++;
        return ok({}, `JSESSIONID=sess${logins}; Path=/; HttpOnly`);
      case "webset":
      case "webget":
        return ok(wrap("t"));
      case "accgetallfamily":
        return ok(wrap({ family_id: "fam1", members: [{ firstName: "Anna", role: "Admin", email: "x@y" }] }));
      case "evtsync":
        return ok(wrap({ updatedCreated: [] }));
      case "evtcreate":
        return ok(wrap({ eventId: "e1", text: call.body.get("text"), startDate: call.body.get("startDate"), endDate: call.body.get("endDate") }));
      default:
        return new Response("not found", { status: 404 });
    }
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch };
}

const baseOptions = { email: "me@example.com", password: "secret", timeZone: "Europe/Berlin" };

afterEach(() => resetClients());

describe("plugin metadata", () => {
  it("declares read tools and optional write tools", () => {
    const meta = getToolPluginMetadata(entry)!;
    expect(meta.tools.map((t) => t.name)).toEqual([
      "familywall_list_events",
      "familywall_list_members",
      "familywall_create_event",
      "familywall_update_event",
      "familywall_delete_event",
    ]);
    const optional = meta.tools.filter((t) => (t as { optional?: boolean }).optional).map((t) => t.name);
    expect(optional).toEqual(["familywall_create_event", "familywall_update_event", "familywall_delete_event"]);
  });
});

describe("FamilyWallClient", () => {
  it("logs in once, sends session cookie and csrf token, and lists events for the family", async () => {
    const fw = fakeFamilyWall();
    const client = new FamilyWallClient({ ...baseOptions, fetchImpl: fw.fetchImpl });
    await Promise.all([client.listEvents(), client.listEvents()]);
    expect(fw.calls.filter((c) => c.url.endsWith("/log2in"))).toHaveLength(1);
    const sync = fw.calls.find((c) => c.url.endsWith("/evtsync"))!;
    expect(sync.body.get("calendarId")).toBe("calendar/fam1");
    expect(sync.headers.cookie).toBe("JSESSIONID=sess1");
    expect(sync.headers.tokencsrf).toBe("sess1");
  });

  it("uses the configured time zone instead of Europe/London when creating", async () => {
    const fw = fakeFamilyWall();
    const client = new FamilyWallClient({ ...baseOptions, fetchImpl: fw.fetchImpl });
    await client.createEvent({ text: "Zahnarzt", startDate: "2026-12-01T10:00:00", endDate: "2026-12-01T11:00:00", where: "", description: "", color: "#4A90E2" });
    expect(fw.calls.find((c) => c.url.endsWith("/evtcreate"))!.body.get("timeZone")).toBe("Europe/Berlin");
  });

  it("re-logs in once when the session expires", async () => {
    const fw = fakeFamilyWall({
      evtsync: (_c, n) => (n === 1 ? new Response("expired", { status: 401 }) : ok(wrap({ updatedCreated: [{ eventId: "e9" }] }))),
    });
    const client = new FamilyWallClient({ ...baseOptions, fetchImpl: fw.fetchImpl });
    expect(await client.listEvents()).toEqual([{ eventId: "e9" }]);
    expect(fw.calls.filter((c) => c.url.endsWith("/log2in"))).toHaveLength(2);
    expect(fw.calls.filter((c) => c.url.endsWith("/evtsync")).at(-1)!.headers.cookie).toBe("JSESSIONID=sess2");
  });

  it("throws a clear error when login yields no session", async () => {
    const fw = fakeFamilyWall({ log2in: () => new Response("{}", { status: 200 }) });
    const client = new FamilyWallClient({ ...baseOptions, fetchImpl: fw.fetchImpl });
    await expect(client.listEvents()).rejects.toThrow(FamilyWallError);
    await expect(client.listEvents()).rejects.toThrow(/login failed/);
  });

  it("rejects missing credentials", () => {
    expect(() => new FamilyWallClient({ ...baseOptions, password: "" })).toThrow(/must be configured/);
  });
});

type RegisteredTool = { name: string; execute: (id: string, params: unknown) => Promise<{ details: any }> };

function registerTools(pluginConfig: Record<string, unknown>): Record<string, RegisteredTool> {
  const tools: Record<string, RegisteredTool> = {};
  (entry as unknown as { register: (api: unknown) => void }).register({
    pluginConfig,
    registerTool: (tool: RegisteredTool) => (tools[tool.name] = tool),
  });
  return tools;
}

describe("tools", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("refuses to create or delete events unless explicitly allowed", async () => {
    const fw = fakeFamilyWall();
    vi.stubGlobal("fetch", fw.fetchImpl);
    const args = { title: "x", start: "2026-12-01T10:00", end: "2026-12-01T11:00" };
    await expect(registerTools(baseOptions).familywall_create_event.execute("t1", args)).rejects.toThrow(/read-only/);
    await expect(
      registerTools({ ...baseOptions, allowWrite: true }).familywall_delete_event.execute("t2", { eventId: "e1" }),
    ).rejects.toThrow(/Deleting is disabled/);
    expect(fw.calls).toHaveLength(0);
  });

  it("creates an event with normalized local times when writing is allowed", async () => {
    const fw = fakeFamilyWall();
    vi.stubGlobal("fetch", fw.fetchImpl);
    const result = await registerTools({ ...baseOptions, allowWrite: true }).familywall_create_event.execute("t3", {
      title: " Elternabend ",
      start: "2026-12-02 19:00",
      end: "2026-12-02T20:30",
    });
    const body = fw.calls.find((c) => c.url.endsWith("/evtcreate"))!.body;
    expect(body.get("text")).toBe("Elternabend");
    expect(body.get("startDate")).toBe("2026-12-02T19:00:00");
    expect(result.details).toMatchObject({ id: "e1", title: "Elternabend", start: "2026-12-02T19:00:00" });
  });

  it("lists members without exposing email addresses", async () => {
    vi.stubGlobal("fetch", fakeFamilyWall().fetchImpl);
    const result = await registerTools(baseOptions).familywall_list_members.execute("t4", {});
    expect(result.details).toEqual({ members: [{ firstName: "Anna", role: "Admin" }] });
  });
});

describe("dates and filtering", () => {
  it("normalizes local input and rejects invalid dates", () => {
    expect(normalizeLocalDateTime("2026-12-24")).toBe("2026-12-24T00:00:00");
    expect(normalizeLocalDateTime("2026-12-24", true)).toBe("2026-12-24T23:59:59");
    expect(normalizeLocalDateTime("2026-12-24 18:30")).toBe("2026-12-24T18:30:00");
    expect(() => normalizeLocalDateTime("2026-02-30")).toThrow();
    expect(() => normalizeLocalDateTime("morgen")).toThrow();
  });

  it("converts instants with offsets and epoch millis into the configured zone", () => {
    expect(toLocalWallTime("2026-07-01T08:00:00Z", "Europe/Berlin")).toBe("2026-07-01T10:00:00");
    expect(toLocalWallTime(Date.UTC(2026, 0, 1, 12), "Europe/Berlin")).toBe("2026-01-01T13:00:00");
    expect(toLocalWallTime("2026-03-01T10:00:00.000", "Europe/Berlin")).toBe("2026-03-01T10:00:00");
  });

  it("filters by overlapping window and text, sorted by start", () => {
    const events = [
      { eventId: "a", text: "Schwimmen", startDate: "2026-12-03T16:00:00", endDate: "2026-12-03T17:00:00" },
      { eventId: "b", text: "Zahnarzt", startDate: "2026-12-01T09:00:00", endDate: "2026-12-01T10:00:00" },
      { eventId: "c", text: "Urlaub", startDate: "2026-11-28T00:00:00", endDate: "2026-12-02T00:00:00" },
      { eventId: "d", text: "Zahnarzt", startDate: "2027-01-10T09:00:00", endDate: "2027-01-10T10:00:00" },
    ].map((e) => toPublicEvent(e, "Europe/Berlin"));
    expect(filterEvents(events, "2026-12-01T00:00:00", "2026-12-31T23:59:59", undefined).map((e) => e.id)).toEqual(["c", "b", "a"]);
    expect(filterEvents(events, "2026-12-01T00:00:00", "2027-12-31T23:59:59", "zahn").map((e) => e.id)).toEqual(["b", "d"]);
  });
});
