// FamilyWall web API client.
// Protocol derived from https://github.com/Tomsoz/familywall-api (MIT, (c) Tomsoz),
// which itself ports https://github.com/ryanhunt/familywall-api.
// This is FamilyWall's private web API; it is undocumented and may change without notice.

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
  jsessionid: string;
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
      return unwrap<T>(await this.post(endpoint, body(session), session.jsessionid, signal), endpoint);
    } catch (error) {
      if (!(error instanceof FamilyWallError && error.authFailure)) throw error;
      this.session = null;
      session = await this.ensureSession(signal);
      return unwrap<T>(await this.post(endpoint, body(session), session.jsessionid, signal), endpoint);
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
      null,
      signal,
    );
    const jsessionid = extractJsessionId(response.headers);
    await response.body?.cancel();
    if (!response.ok || !jsessionid) {
      // The upstream library observed sporadic logins without a session cookie and retries.
      if (response.ok && attempt < 1) return this.login(signal, attempt + 1);
      throw new FamilyWallError("FamilyWall login failed. Check email and password.", true);
    }

    // The official web app marks the session as a web session before using it.
    await this.post("webset", { partnerScope: "Family", var: "a", value: "t" }, jsessionid, signal);
    await this.post("webget", { partnerScope: "Family", var: "a" }, jsessionid, signal);

    const all = unwrap<{ family_id?: string; members?: RawMember[] }>(
      await this.post(
        "accgetallfamily",
        { partnerScope: "Family", a01call: "prfgetProfiles", a02call: "famlistfamily" },
        jsessionid,
        signal,
      ),
      "accgetallfamily",
    );
    if (!all?.family_id) {
      throw new FamilyWallError("FamilyWall login succeeded but no family was found for this account.");
    }
    return { jsessionid, familyId: all.family_id, members: all.members ?? [] };
  }

  private async post(endpoint: string, body: FormBody, jsessionid: string, signal?: AbortSignal): Promise<unknown> {
    const response = await this.request(endpoint, body, jsessionid, signal);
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

  private async request(
    endpoint: string,
    body: FormBody,
    jsessionid: string | null,
    signal?: AbortSignal,
  ): Promise<Response> {
    const headers: Record<string, string> = {
      accept: "application/json, text/javascript, */*; q=0.01",
      "content-type": "application/x-www-form-urlencoded; charset=UTF-8",
      origin: "https://www.familywall.com",
      referer: "https://www.familywall.com/",
      "user-agent": USER_AGENT,
    };
    if (jsessionid) {
      headers.tokencsrf = jsessionid;
      headers.cookie = `JSESSIONID=${jsessionid}`;
    }
    const timeout = AbortSignal.timeout(this.timeoutMs);
    return this.fetchImpl(`${this.baseUrl}/${endpoint}`, {
      method: "POST",
      headers,
      body: new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)])).toString(),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error",
    });
  }
}

function extractJsessionId(headers: Headers): string | null {
  const cookies = typeof headers.getSetCookie === "function" ? headers.getSetCookie() : [headers.get("set-cookie") ?? ""];
  for (const cookie of cookies) {
    const match = /(?:^|[\s,;])JSESSIONID=([^;,\s]+)/.exec(cookie);
    if (match) return match[1];
  }
  return null;
}

// FamilyWall wraps each sub-call result as { a00: { r: { r: <value> } } }; anything else is treated as an error.
function unwrap<T>(json: unknown, endpoint: string): T {
  const a00 = (json as { a00?: { r?: { r?: unknown }; ex?: unknown } } | null)?.a00;
  if (a00?.r && "r" in a00.r) return a00.r.r as T;
  const detail = describeError(a00?.ex ?? json);
  const authFailure = /auth|login|session|logged|csrf|forbidden/i.test(detail);
  throw new FamilyWallError(`FamilyWall ${endpoint} returned an error${detail ? `: ${detail}` : ""}.`, authFailure);
}

function describeError(value: unknown): string {
  if (!value || typeof value !== "object") return "";
  const v = value as Record<string, unknown>;
  const text = [v.message, v.code, v.errorCode, v.type].filter((x) => typeof x === "string").join(" ");
  return text.slice(0, 200);
}
