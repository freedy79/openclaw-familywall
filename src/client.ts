// FamilyWall web API client.
// Protocol knowledge derived from (all MIT):
//   https://github.com/Tomsoz/familywall-api (calendar, (c) Tomsoz)
//   https://github.com/MarcBucher/ha-familywall (lists, session handling, (c) MarcBucher)
//   https://github.com/ryanhunt/familywall-api (original port)
// This is FamilyWall's private web API; it is undocumented and may change without notice.

import { parseCategories, parseItems, parseLists, type FwCategory, type FwItem, type FwList } from "./lists.js";

export const DEFAULT_BASE_URL = "https://api.familywall.com/api";
const DEFAULT_TIMEOUT_MS = 20_000;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

export type FormBody = Record<string, string | number | boolean>;

export interface FamilyWallClientOptions {
  email: string;
  password: string;
  timeZone: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface RawEvent {
  eventId: string;
  text?: string;
  description?: string;
  where?: string;
  startDate?: string;
  endDate?: string;
  color?: string;
  [key: string]: unknown;
}

export interface EventInput {
  text: string;
  startDate: string;
  endDate: string;
  where: string;
  description: string;
  color: string;
}

export interface RawMember {
  firstName?: string;
  role?: string;
  [key: string]: unknown;
}

interface Session {
  csrf: string;
  // All cookies, not just JSESSIONID: FamilyWall's AWS load balancer sets AWSALB stickiness
  // cookies; without them later calls hit a backend that does not know the session (NOAUTHENT).
  cookies: Map<string, string>;
  familyId: string;
  members: RawMember[];
}

export class FamilyWallError extends Error {
  constructor(
    message: string,
    readonly authFailure = false,
  ) {
    super(message);
    this.name = "FamilyWallError";
  }
}

export class FamilyWallClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private session: Session | null = null;
  private sessionPromise: Promise<Session> | null = null;

  constructor(private readonly options: FamilyWallClientOptions) {
    if (!options.email || !options.password) {
      throw new FamilyWallError("FamilyWall email and password must be configured.", true);
    }
    this.baseUrl = options.baseUrl ?? DEFAULT_BASE_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  // ---- Calendar ----

  async listEvents(signal?: AbortSignal): Promise<RawEvent[]> {
    const result = await this.call<{ updatedCreated?: RawEvent[] }>(
      "evtsync",
      (s) => ({
        partnerScope: "Family",
        calendarId: `calendar/${s.familyId}`,
        a01call: "evtcallist",
        a01withtask: "true",
        a01withmeal: "true",
        a01withfolder: "true",
        a01withAllFamilies: "true",
        a01withExternal: "true",
        a01withOnError: "true",
      }),
      signal,
    );
    return result?.updatedCreated ?? [];
  }

  async createEvent(event: EventInput, signal?: AbortSignal): Promise<RawEvent> {
    return this.call<RawEvent>("evtcreate", () => this.eventBody(event), signal);
  }

  async updateEvent(eventId: string, event: EventInput, signal?: AbortSignal): Promise<RawEvent> {
    return this.call<RawEvent>("evtupdate", () => ({ metaId: eventId, ...this.eventBody(event) }), signal);
  }

  async deleteEvent(eventId: string, signal?: AbortSignal): Promise<boolean> {
    const result = await this.call<string | boolean>(
      "evtdelete",
      () => ({ partnerScope: "Family", option: "All", "eventId.0": eventId }),
      signal,
    );
    return result === true || result === "true";
  }

  async listMembers(signal?: AbortSignal): Promise<RawMember[]> {
    return (await this.ensureSession(signal)).members;
  }

  // ---- Lists (shopping, to-do, ...) ----

  async getLists(signal?: AbortSignal): Promise<FwList[]> {
    return parseLists(await this.call<unknown>("taskgettasklists", () => ({ partnerScope: "Family" }), signal));
  }

  async getItems(listId: string, signal?: AbortSignal): Promise<FwItem[]> {
    return parseItems(
      await this.call<unknown>("tasklist", () => ({ partnerScope: "Family", a00listId: listId }), signal),
    );
  }

  async getCategories(list: FwList, signal?: AbortSignal): Promise<FwCategory[]> {
    if (!list.rawType) return [];
    const result = await this.call<unknown>(
      "taskcategorylist",
      () => ({
        partnerScope: "Family",
        a00tasklistType: list.rawType!,
        a00locale: "de",
        a00filterTasklistId: list.id,
      }),
      signal,
    );
    return parseCategories(result, list.id);
  }

  // The web app uses taskcreate2/taskupdate2 because plain taskcreate ignores the list id.
  async addItem(listId: string, text: string, categoryId?: string, signal?: AbortSignal): Promise<void> {
    const body: FormBody = { partnerScope: "Family", a00taskListId: listId, a00text: text };
    if (categoryId) body.a00taskCategoryId = categoryId;
    await this.call("taskcreate2", () => body, signal);
  }

  async renameItem(listId: string, itemId: string, text: string, signal?: AbortSignal): Promise<void> {
    await this.call(
      "taskupdate2",
      () => ({ partnerScope: "Family", a00taskId: itemId, a00metaId: itemId, a00taskListId: listId, a00text: text }),
      signal,
    );
  }

  async setItemCompleted(itemId: string, completed: boolean, signal?: AbortSignal): Promise<void> {
    await this.call("taskmark", () => ({ partnerScope: "Family", a00taskId: itemId, a00complete: completed }), signal);
  }

  async deleteItem(itemId: string, signal?: AbortSignal): Promise<void> {
    await this.call("taskdelete", () => ({ partnerScope: "Family", a00taskId: itemId }), signal);
  }

  // ---- Internals ----

  private eventBody(event: EventInput): FormBody {
    return {
      partnerScope: "Family",
      picture: "$empty",
      timeZone: this.options.timeZone,
      isToAll: "false",
      private: "",
      recurrencyInterval: "1",
      recurrency: "NONE",
      byDay: "",
      byMonthDay: "",
      recurrencyEndDate: "$empty",
      reminderList: "$empty",
      text: event.text,
      startDate: event.startDate,
      endDate: event.endDate,
      where: event.where,
      description: event.description,
      color: event.color,
    };
  }

  // Runs an authenticated call; on an auth-looking failure, logs in again once and retries.
  private async call<T>(endpoint: string, body: (s: Session) => FormBody, signal?: AbortSignal): Promise<T> {
    let session = await this.ensureSession(signal);
    try {
      return unwrap<T>(await this.post(endpoint, body(session), session, signal), endpoint);
    } catch (error) {
      if (!(error instanceof FamilyWallError && error.authFailure)) throw error;
      this.session = null;
      session = await this.ensureSession(signal);
      return unwrap<T>(await this.post(endpoint, body(session), session, signal), endpoint);
    }
  }

  private ensureSession(signal?: AbortSignal): Promise<Session> {
    if (this.session) return Promise.resolve(this.session);
    this.sessionPromise ??= this.login(signal)
      .then((session) => (this.session = session))
      .finally(() => {
        this.sessionPromise = null;
      });
    return this.sessionPromise;
  }

  private async login(signal?: AbortSignal, attempt = 0): Promise<Session> {
    const session: Session = { csrf: "", cookies: new Map(), familyId: "", members: [] };
    const response = await this.request(
      "log2in",
      {
        partnerScope: "Family",
        a01call: "log2get",
        transactional: true,
        a00generateAutologinToken: true,
        a00identifier: this.options.email,
        a00password: this.options.password,
      },
      session,
      signal,
    );
    const json = await response.json().catch(() => null);
    const a00 = (json as { a00?: unknown } | null)?.a00;
    const apiError = callError(a00);
    if (a00 && apiError && apiError !== "response without result") {
      throw new FamilyWallError(`FamilyWall login failed: ${apiError}`, true);
    }
    const tokenCsrf = (a00 as { r?: { r?: { tokenCsrf?: unknown } } } | undefined)?.r?.r?.tokenCsrf;
    session.csrf = (typeof tokenCsrf === "string" && tokenCsrf) || session.cookies.get("JSESSIONID") || "";
    if (!response.ok || !session.csrf) {
      // ha-familywall observed sporadic logins without a session and retries.
      if (response.ok && attempt < 2) return this.login(signal, attempt + 1);
      throw new FamilyWallError("FamilyWall login failed. Check email and password.", true);
    }

    // The official web app marks the session as a web session before using it.
    await this.post("webset", { partnerScope: "Family", var: "a", value: "t" }, session, signal);
    await this.post("webget", { partnerScope: "Family", var: "a" }, session, signal);

    const all = unwrap<{ family_id?: string; members?: RawMember[] }>(
      await this.post(
        "accgetallfamily",
        { partnerScope: "Family", a01call: "prfgetProfiles", a02call: "famlistfamily" },
        session,
        signal,
      ),
      "accgetallfamily",
    );
    if (!all?.family_id) {
      throw new FamilyWallError("FamilyWall login succeeded but no family was found for this account.");
    }
    session.familyId = all.family_id;
    session.members = all.members ?? [];
    return session;
  }

  private async post(endpoint: string, body: FormBody, session: Session, signal?: AbortSignal): Promise<unknown> {
    const response = await this.request(endpoint, body, session, signal);
    if (response.status === 401 || response.status === 403) {
      throw new FamilyWallError(`FamilyWall rejected the session (${response.status}).`, true);
    }
    if (!response.ok) {
      throw new FamilyWallError(`FamilyWall request ${endpoint} failed with HTTP ${response.status}.`);
    }
    try {
      return await response.json();
    } catch {
      throw new FamilyWallError(`FamilyWall returned a non-JSON response for ${endpoint}.`, true);
    }
  }

  private async request(endpoint: string, body: FormBody, session: Session, signal?: AbortSignal): Promise<Response> {
    const headers: Record<string, string> = {
      accept: "application/json, text/javascript, */*; q=0.01",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: "https://www.familywall.com",
      referer: "https://www.familywall.com/",
      "user-agent": USER_AGENT,
    };
    if (session.csrf) headers.tokencsrf = session.csrf;
    if (session.cookies.size) {
      headers.cookie = [...session.cookies].map(([k, v]) => `${k}=${v}`).join("; ");
    }
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const response = await this.fetchImpl(`${this.baseUrl}/${endpoint}`, {
      method: "POST",
      headers,
      body: new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)])).toString(),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error",
    });
    storeCookies(response.headers, session.cookies);
    return response;
  }
}

function storeCookies(headers: Headers, jar: Map<string, string>): void {
  const raw =
    typeof headers.getSetCookie === "function"
      ? headers.getSetCookie()
      : (headers.get("set-cookie") ?? "").split(/,(?=\s*[A-Za-z0-9_.-]+=)/);
  for (const cookie of raw) {
    const match = /^\s*([^=;\s]+)=([^;]*)/.exec(cookie);
    if (!match) continue;
    if (match[2]) jar.set(match[1], match[2]);
    else jar.delete(match[1]);
  }
}

// Each sub-call result looks like { r: { r: <value> } }; failures carry "ex" or "un" (possibly nested).
function callError(call: unknown): string | null {
  if (!call || typeof call !== "object") return "malformed response";
  const c = call as Record<string, unknown>;
  for (const key of ["ex", "un"]) {
    if (key in c) {
      let err = c[key];
      while (err && typeof err === "object" && typeof (err as Record<string, unknown>)[key] === "object") {
        err = (err as Record<string, unknown>)[key];
      }
      const message = err && typeof err === "object" ? (err as Record<string, unknown>).message : err;
      return String(message ?? "unknown error").slice(0, 200);
    }
  }
  if (!c.r || typeof c.r !== "object") return "response without result";
  return null;
}

function unwrap<T>(json: unknown, endpoint: string): T {
  const a00 = (json as { a00?: unknown } | null)?.a00;
  const error = callError(a00);
  if (!error) return (a00 as { r: { r?: unknown } }).r.r as T;
  const authFailure = /auth|login|session|logged|csrf|forbidden/i.test(error);
  throw new FamilyWallError(`FamilyWall ${endpoint} returned an error: ${error}.`, authFailure);
}
