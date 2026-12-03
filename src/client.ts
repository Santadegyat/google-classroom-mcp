/**
 * Classroom web-client session + batchexecute RPC.
 *
 * The Classroom web app talks to its backend through Google's internal
 * "batchexecute" endpoint. Each call is identified by an rpc id and carries a
 * JSPB (array-encoded protobuf) payload. Auth is the browser session: cookies
 * plus the XSRF token (`at`) embedded in the page HTML.
 */
import { HttpResponse, ORIGIN, Transport } from "./http.js";

export class RpcError extends Error {
  constructor(
    public rpcId: string,
    public code: number | null,
    message: string,
  ) {
    super(message);
  }
}

export interface SessionInfo {
  at: string;
  fsid: string;
  bl: string;
  apiKey: string;
  userId: string;
  email?: string;
  name?: string;
}

const RPC_HINTS: Record<number, string> = {
  3: "INVALID_ARGUMENT (the request shape was rejected)",
  5: "NOT_FOUND",
  7: "PERMISSION_DENIED",
  9: "FAILED_PRECONDITION",
  13: "INTERNAL (often a missing/invalid field mask)",
  16: "UNAUTHENTICATED (session expired; refresh your cookies)",
};

/** Big numeric ids must be sent as JSON numbers; keep precision for ids >= 2^53. */
export function num(id: string | number | bigint): number | bigint {
  if (typeof id !== "string") return id;
  const s = id.trim();
  if (!/^\d+$/.test(s)) throw new Error(`Expected a numeric id, got "${id}"`);
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : BigInt(s);
}

export function stringify(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? `__BIG${x}__` : x)).replace(/"__BIG(\d+)__"/g, "$1");
}

function wizValue(html: string, key: string): string | undefined {
  const m = html.match(new RegExp(`"${key}":"((?:[^"\\\\]|\\\\.)*)"`));
  if (!m) return undefined;
  try {
    return JSON.parse(`"${m[1]}"`);
  } catch {
    return m[1];
  }
}

function firstDigits(v: unknown): string | undefined {
  if (typeof v === "string" && /^\d{5,}$/.test(v)) return v;
  if (Array.isArray(v))
    for (const x of v) {
      const r = firstDigits(x);
      if (r) return r;
    }
  return undefined;
}

export class ClassroomClient {
  private session?: SessionInfo;
  private sessionPromise?: Promise<SessionInfo>;
  private reqid = Math.floor(Math.random() * 90000) + 10000;

  constructor(
    public readonly transport: Transport,
    public readonly authuser = 0,
    private readonly overrides: Partial<SessionInfo> = {},
  ) {}

  get base() {
    return `${ORIGIN}/u/${this.authuser}`;
  }

  async getSession(force = false): Promise<SessionInfo> {
    if (force) {
      this.session = undefined;
      this.sessionPromise = undefined;
    }
    if (this.session) return this.session;
    this.sessionPromise ??= this.loadSession().then(
      (s) => (this.session = s),
      (e) => {
        this.sessionPromise = undefined;
        throw e;
      },
    );
    return this.sessionPromise;
  }

  private async loadSession(): Promise<SessionInfo> {
    const res = await this.transport({ method: "GET", url: `${this.base}/h`, headers: { accept: "text/html" } });
    const html = await res.text();
    if (res.url.includes("accounts.google.com") || res.url.includes("ServiceLogin") || !html.includes("WIZ_global_data"))
      throw new Error(
        `Not signed in to Google Classroom (landed on ${new URL(res.url).hostname}${new URL(res.url).pathname}). ` +
          "Your session cookies are missing or expired; export fresh ones while signed in.",
      );
    const at = wizValue(html, "SNlM0e");
    const fsid = wizValue(html, "FdrFJe");
    const bl = wizValue(html, "cfb2h");
    const apiKey = wizValue(html, "rPBs1d") ?? "AIzaSyCnp0SYMj4fXxYR7_xOWZpbPekX9X4-bHk";
    if (!at || !fsid || !bl) throw new Error("Could not read session tokens (SNlM0e/FdrFJe/cfb2h) from the Classroom page.");
    let userId = this.overrides.userId;
    if (!userId) {
      const raw = wizValue(html, "aJoAne");
      if (raw) {
        try {
          userId = firstDigits(JSON.parse("[" + raw.replace(/^%\.@\./, "")));
        } catch {
          userId = raw.match(/"(\d{6,})"/)?.[1];
        }
      }
    }
    if (!userId) throw new Error("Could not determine your Classroom user id. Set GCLASSROOM_USER_ID.");
    return { at, fsid, bl, apiKey, userId, email: wizValue(html, "oPEP7c"), ...this.overrides } as SessionInfo;
  }

  async me(): Promise<string> {
    return (await this.getSession()).userId;
  }

  /** Call one batchexecute RPC and return its decoded JSON payload. */
  async rpc<T = any>(rpcId: string, payload: unknown, retry = true): Promise<T> {
    const s = await this.getSession();
    const qs = new URLSearchParams({
      rpcids: rpcId,
      "source-path": `/u/${this.authuser}/h`,
      "f.sid": s.fsid,
      bl: s.bl,
      hl: "en",
      "soc-app": "1",
      "soc-platform": "1",
      "soc-device": "1",
      _reqid: String((this.reqid += 100000)),
      rt: "c",
    });
    const freq = stringify([[[rpcId, stringify(payload), null, "generic"]]]);
    const body = `f.req=${encodeURIComponent(freq)}&at=${encodeURIComponent(s.at)}&`;
    let res: HttpResponse;
    try {
      res = await this.transport({
        method: "POST",
        url: `${this.base}/_/ClassroomUi/data/batchexecute?${qs}`,
        headers: {
          "content-type": "application/x-www-form-urlencoded;charset=UTF-8",
          "x-same-domain": "1",
          origin: ORIGIN,
          referer: `${this.base}/h`,
        },
        body,
      });
    } catch (e) {
      if (retry) return this.rpc(rpcId, payload, false);
      throw e;
    }
    const text = await res.text();
    if (res.status !== 200) {
      if (retry && (res.status === 400 || res.status === 401 || res.status === 403)) {
        await this.getSession(true);
        return this.rpc(rpcId, payload, false);
      }
      throw new RpcError(rpcId, null, `HTTP ${res.status} from ${rpcId}: ${text.slice(0, 300)}`);
    }
    try {
      return parseBatch(text, rpcId) as T;
    } catch (e) {
      if (retry && e instanceof RpcError && e.code === 16) {
        await this.getSession(true);
        return this.rpc(rpcId, payload, false);
      }
      throw e;
    }
  }
}

export function parseBatch(text: string, rpcId: string): any {
  for (const line of text.split("\n")) {
    if (!line.startsWith("[")) continue;
    let arr: any;
    try {
      arr = JSON.parse(line);
    } catch {
      continue;
    }
    for (const e of arr) {
      if (!Array.isArray(e)) continue;
      if (e[0] === "wrb.fr" && e[1] === rpcId) {
        if (typeof e[2] === "string") return JSON.parse(e[2]);
        const code = Array.isArray(e[5]) ? e[5][0] : null;
        throw new RpcError(
          rpcId,
          code,
          `Classroom rejected ${rpcId}: status ${code ?? "?"}${code != null && RPC_HINTS[code] ? ` ${RPC_HINTS[code]}` : ""}`,
        );
      }
      if (e[0] === "er") throw new RpcError(rpcId, null, `Classroom returned an error for ${rpcId}: ${JSON.stringify(e).slice(0, 200)}`);
    }
  }
  throw new RpcError(rpcId, null, `No response for ${rpcId} in batchexecute output: ${text.slice(0, 200)}`);
}
