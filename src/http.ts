/**
 * Pluggable HTTP layer. The default implementation runs in Node with a cookie jar;
 * tests can swap in a transport that executes inside a signed-in browser tab.
 */
import crypto from "node:crypto";
import { CookieJar } from "./cookies.js";

export interface HttpRequest {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  body?: string | Uint8Array;
}

export interface HttpResponse {
  status: number;
  url: string;
  contentType: string;
  text(): Promise<string>;
  bytes(): Promise<Uint8Array>;
}

export type Transport = (req: HttpRequest) => Promise<HttpResponse>;

export const ORIGIN = "https://classroom.google.com";

export function sapisidHash(jar: CookieJar, origin = ORIGIN): string {
  const ts = Math.floor(Date.now() / 1000);
  const parts: string[] = [];
  const add = (label: string, cookie: string) => {
    const v = jar.get(cookie, "google.com") ?? jar.get(cookie);
    if (!v) return;
    const h = crypto.createHash("sha1").update(`${ts} ${v} ${origin}`).digest("hex");
    parts.push(`${label} ${ts}_${h}`);
  };
  add("SAPISIDHASH", "SAPISID");
  add("SAPISID1PHASH", "__Secure-1PAPISID");
  add("SAPISID3PHASH", "__Secure-3PAPISID");
  if (!parts.length) throw new Error("SAPISID cookie missing; cannot authenticate Drive requests.");
  return parts.join(" ");
}

/** Node transport: attaches cookies for the target host and absorbs Set-Cookie. */
export function nodeTransport(jar: CookieJar): Transport {
  return async (req) => {
    let url = req.url;
    let method = req.method;
    let body = req.body;
    // Follow redirects manually so cookies are sent to (and updated from) each hop.
    for (let hop = 0; hop < 8; hop++) {
      const host = new URL(url).hostname;
      const headers: Record<string, string> = {
        "user-agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "accept-language": "en-US,en;q=0.9",
        ...(req.headers ?? {}),
      };
      const cookie = jar.header(host);
      if (cookie) headers.cookie = cookie;
      const res = await fetch(url, { method, headers, body: body as any, redirect: "manual" });
      const setCookies = (res.headers as any).getSetCookie?.() ?? [];
      if (setCookies.length) jar.absorb(host, setCookies);
      if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
        url = new URL(res.headers.get("location")!, url).toString();
        if (res.status !== 307 && res.status !== 308) {
          method = "GET";
          body = undefined;
        }
        continue;
      }
      let buf: Uint8Array | undefined;
      const bytes = async () => (buf ??= new Uint8Array(await res.arrayBuffer()));
      return {
        status: res.status,
        url,
        contentType: res.headers.get("content-type") ?? "",
        bytes,
        text: async () => new TextDecoder().decode(await bytes()),
      };
    }
    throw new Error(`Too many redirects fetching ${req.url}`);
  };
}
