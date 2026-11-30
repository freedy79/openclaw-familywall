import { afterEach, describe, expect, it, vi } from "vitest";
import { getToolPluginMetadata } from "openclaw/plugin-sdk/tool-plugin";
import entry, { filterEvents, resetClients, toPublicEvent } from "./index.js";
import { FamilyWallClient, FamilyWallError } from "./client.js";
import { normalizeLocalDateTime, toLocalWallTime } from "./dates.js";

type Call = { url: string; body: URLSearchParams; headers: Record<string, string> };

function ok(json: unknown, ...setCookies: string[]): Response {
  const headers = new Headers({ "content-type": "application/json" });
  for (const c of setCookies) headers.append("set-cookie", c);
  return new Response(JSON.stringify(json), { status: 200, headers });
}

const wrap = (r: unknown) => ({ a00: { r: { r: r } } });

const LISTS = [
  { metaId: "taskList/1", name: "Einkaufsliste", type: "SHOPPING_LIST" },
  { metaId: "taskList/2", name: "Haushalt", type: "TODOS" },
];
const ITEMS = [
  { metaId: "task/a", text: "Milch", complete: false, taskCategoryId: "cat/milk", sortingIndex: 1 },
  { metaId: "task/b", text: "Äpfel", complete: "false", taskCategoryId: "cat/fruit", sortingIndex: 5, quantity: 6 },
  { metaId: "task/c", text: "Brot", complete: false, sortingIndex: 2 },
  { metaId: "task/d", text: "Butter", complete: true, modifDate: "2026-11-30T10:00:00" },
];
const CATEGORIES = [
  { metaId: "cat/milk", name: "Milchprodukte", emoji: "🥛", sortingIndexByTaskList: { "taskList/1": 2 } },
  { metaId: "cat/fruit", name: "Obst & Gemüse", emoji: "🍎", sortingIndexByTaskList: { "taskList/1": 1 } },
  { metaId: "cat/hidden", name: "Versteckt", hiddenByTaskList: ["taskList/1"] },
];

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
        return ok(wrap({}), `JSESSIONID=sess${logins}; Path=/; HttpOnly`, `AWSALB=lb${logins}; Path=/`);
      case "webset":
      case "webget":
        return ok(wrap("t"));
      case "accgetallfamily":
        return ok(wrap({ family_id: "fam1", members: [{ firstName: "Anna", role: "Admin", email: "x@y" }] }));
      case "evtsync":
        return ok(wrap({ updatedCreated: [] }));
      case "evtcreate":
        return ok(wrap({ eventId: "e1", text: call.body.get("text"), startDate: call.body.get("startDate"), endDate: call.body.get("endDate") }));
      case "taskgettasklists":
        return ok(wrap(LISTS));
      case "tasklist":
        return ok(wrap(call.body.get("a00listId") === "taskList/1" ? { items: ITEMS } : { items: [] }));
      case "taskcategorylist":
        return ok(wrap(CATEGORIES));
      case "taskcreate2":
      case "taskupdate2":
      case "taskmark":
      case "taskdelete":
        return ok(wrap(true));
      default:
        return new Response("not found", { status: 404 });
    }
  });
  return { calls, fetchImpl: fetchImpl as unknown as typeof fetch, last: (ep: string) => calls.filter((c) => c.url.endsWith(`/${ep}`)).at(-1) };
}

const baseOptions = { email: "me@example.com", password: "secret", timeZone: "Europe/Berlin" };

type RegisteredTool = { name: string; execute: (id: string, params: unknown) => Promise<{ details: any }> };

function registerTools(pluginConfig: Record<string, unknown>): Record<string, RegisteredTool> {
  const tools: Record<string, RegisteredTool> = {};
  (entry as unknown as { register: (api: unknown) => void }).register({
    pluginConfig,
    registerTool: (tool: RegisteredTool) => (tools[tool.name] = tool),
  });
  return tools;
}

afterEach(() => {
  resetClients();
  vi.unstubAllGlobals();
});

describe("plugin metadata", () => {
  it("declares read tools and optional write tools", () => {
    const meta = getToolPluginMetadata(entry)!;
    const optional = meta.tools.filter((t) => t.optional).map((t) => t.name);
    const required = meta.tools.filter((t) => !t.optional).map((t) => t.name);
    expect(required).toEqual([
      "familywall_list_events",
      "familywall_list_members",
      "familywall_list_lists",
      "familywall_list_items",
    ]);
    expect(optional).toEqual([
      "familywall_create_event",
      "familywall_update_event",
      "familywall_delete_event",
      "familywall_add_item",
      "familywall_update_item",
      "familywall_delete_item",
    ]);
  });
});

describe("FamilyWallClient", () => {
  it("logs in once and sends all session cookies (incl. AWS load balancer) plus csrf token", async () => {
    const fw = fakeFamilyWall();
    const client = new FamilyWallClient({ ...baseOptions, fetchImpl: fw.fetchImpl });
    await Promise.all([client.listEvents(), client.listEvents()]);
    expect(fw.calls.filter((c) => c.url.endsWith("/log2in"))).toHaveLength(1);
    const sync = fw.last("evtsync")!;
    expect(sync.body.get("calendarId")).toBe("calendar/fam1");
    expect(sync.headers.cookie).toBe("JSESSIONID=sess1; AWSALB=lb1");
    expect(sync.headers.tokencsrf).toBe("sess1");
  });

  it("prefers the tokenCsrf returned by login", async () => {
    const fw = fakeFamilyWall({ log2in: () => ok(wrap({ tokenCsrf: "tok" }), "JSESSIONID=s; Path=/") });
    await new FamilyWallClient({ ...baseOptions, fetchImpl: fw.fetchImpl }).listEvents();
    expect(fw.last("evtsync")!.headers.tokencsrf).toBe("tok");
  });

  it("uses the configured time zone instead of Europe/London when creating", async () => {
    const fw = fakeFamilyWall();
    const client = new FamilyWallClient({ ...baseOptions, fetchImpl: fw.fetchImpl });
    await client.createEvent({ text: "Zahnarzt", startDate: "2026-12-01T10:00:00", endDate: "2026-12-01T11:00:00", where: "", description: "", color: "#4A90E2" });
    expect(fw.last("evtcreate")!.body.get("timeZone")).toBe("Europe/Berlin");
  });

  it("re-logs in once when the backend reports NOAUTHENT", async () => {
    const fw = fakeFamilyWall({
      evtsync: (_c, n) =>
        n === 1 ? ok({ a00: { ex: { message: "ruleset NOAUTHENT" } } }) : ok(wrap({ updatedCreated: [{ eventId: "e9" }] })),
    });
    const client = new FamilyWallClient({ ...baseOptions, fetchImpl: fw.fetchImpl });
    expect(await client.listEvents()).toEqual([{ eventId: "e9" }]);
    expect(fw.calls.filter((c) => c.url.endsWith("/log2in"))).toHaveLength(2);
    expect(fw.last("evtsync")!.headers.cookie).toBe("JSESSIONID=sess2; AWSALB=lb2");
  });

  it("surfaces login errors and missing sessions", async () => {
    const bad = fakeFamilyWall({ log2in: () => ok({ a00: { ex: { ex: { message: "Bad credentials" } } } }) });
    await expect(new FamilyWallClient({ ...baseOptions, fetchImpl: bad.fetchImpl }).listEvents()).rejects.toThrow(
      /login failed: Bad credentials/,
    );
    const none = fakeFamilyWall({ log2in: () => new Response("{}", { status: 200 }) });
    await expect(new FamilyWallClient({ ...baseOptions, fetchImpl: none.fetchImpl }).listEvents()).rejects.toThrow(
      FamilyWallError,
    );
  });

  it("rejects missing credentials", () => {
    expect(() => new FamilyWallClient({ ...baseOptions, password: "" })).toThrow(/must be configured/);
  });
});

describe("calendar tools", () => {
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
    const body = fw.last("evtcreate")!.body;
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

describe("list tools", () => {
  it("lists items of the shopping list by keyword, grouped by category, open items only", async () => {
    vi.stubGlobal("fetch", fakeFamilyWall().fetchImpl);
    const { details } = await registerTools(baseOptions).familywall_list_items.execute("l1", { list: "einkauf" });
    expect(details.list).toEqual({ id: "taskList/1", name: "Einkaufsliste", type: "shopping" });
    expect(details.categories).toEqual(["Obst & Gemüse", "Milchprodukte"]);
    expect(details.openCount).toBe(3);
    expect(details.items.map((i: { text: string }) => i.text)).toEqual(["Brot", "Äpfel", "Milch"]);
    expect(details.items[1]).toMatchObject({ quantity: "6", category: "🍎 Obst & Gemüse" });
  });

  it("rejects unknown lists with the available names", async () => {
    vi.stubGlobal("fetch", fakeFamilyWall().fetchImpl);
    await expect(registerTools(baseOptions).familywall_list_items.execute("l2", { list: "Urlaub" })).rejects.toThrow(
      /Available: Einkaufsliste, Haushalt/,
    );
  });

  it("keeps lists read-only unless allowListWrite is set, independent of allowWrite", async () => {
    const fw = fakeFamilyWall();
    vi.stubGlobal("fetch", fw.fetchImpl);
    const tools = registerTools({ ...baseOptions, allowWrite: true });
    await expect(tools.familywall_add_item.execute("l3", { list: "einkauf", text: "Eier" })).rejects.toThrow(/lists are read-only/);
    expect(fw.calls).toHaveLength(0);
  });

  it("adds an item with a resolved category and skips duplicates", async () => {
    const fw = fakeFamilyWall();
    vi.stubGlobal("fetch", fw.fetchImpl);
    const tools = registerTools({ ...baseOptions, allowListWrite: true });
    const added = await tools.familywall_add_item.execute("l4", { list: "Einkaufsliste", text: " Bananen ", category: "obst & gemüse" });
    expect(added.details).toMatchObject({ added: true, text: "Bananen", category: "Obst & Gemüse" });
    const body = fw.last("taskcreate2")!.body;
    expect([body.get("a00taskListId"), body.get("a00text"), body.get("a00taskCategoryId")]).toEqual(["taskList/1", "Bananen", "cat/fruit"]);

    const dup = await tools.familywall_add_item.execute("l5", { list: "einkauf", text: "milch" });
    expect(dup.details).toMatchObject({ added: false, reason: "already on the list" });
    expect(fw.calls.filter((c) => c.url.endsWith("/taskcreate2"))).toHaveLength(1);
  });

  it("checks off an item and refuses ids from other lists", async () => {
    const fw = fakeFamilyWall();
    vi.stubGlobal("fetch", fw.fetchImpl);
    const tools = registerTools({ ...baseOptions, allowListWrite: true });
    const res = await tools.familywall_update_item.execute("l6", { list: "einkauf", itemId: "task/a", completed: true });
    expect(res.details).toMatchObject({ id: "task/a", completed: true });
    expect(fw.last("taskmark")!.body.get("a00complete")).toBe("true");
    expect(fw.last("taskupdate2")).toBeUndefined();
    await expect(tools.familywall_update_item.execute("l7", { list: "Haushalt", itemId: "task/a", completed: true })).rejects.toThrow(
      /No item/,
    );
  });

  it("requires allowDelete to delete items", async () => {
    const fw = fakeFamilyWall();
    vi.stubGlobal("fetch", fw.fetchImpl);
    await expect(
      registerTools({ ...baseOptions, allowListWrite: true }).familywall_delete_item.execute("l8", { list: "einkauf", itemId: "task/a" }),
    ).rejects.toThrow(/Deleting is disabled/);
    const res = await registerTools({ ...baseOptions, allowListWrite: true, allowDelete: true }).familywall_delete_item.execute("l9", {
      list: "einkauf",
      itemId: "task/a",
    });
    expect(res.details).toMatchObject({ deleted: true, item: { text: "Milch" } });
    expect(fw.last("taskdelete")!.body.get("a00taskId")).toBe("task/a");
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
