/**
 * Cookie loading and a small cookie jar.
 *
 * Sources, in order of precedence:
 *   1. GCLASSROOM_COOKIES       raw "Cookie:" header value (name=value; name2=value2)
 *   2. GCLASSROOM_COOKIES_FILE  path to a Netscape cookies.txt, a JSON export
 *                               (array of {name, value, domain}) or a raw header
 *   3. GCLASSROOM_BROWSER       read straight from a local Chromium-family browser
 *                               profile (chrome, brave, edge, arc, chromium, vivaldi)
 */
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface Cookie {
  name: string;
  value: string;
  /** Leading dot = domain cookie; no dot = host-only. */
  domain: string;
}

export class CookieJar {
  private cookies = new Map<string, Cookie>();

  constructor(cookies: Cookie[] = []) {
    for (const c of cookies) this.set(c);
  }

  set(c: Cookie) {
    this.cookies.set(`${c.domain}|${c.name}`, c);
  }

  get(name: string, host = "classroom.google.com"): string | undefined {
    return this.forHost(host).find((c) => c.name === name)?.value;
  }

  forHost(host: string): Cookie[] {
    const out = new Map<string, Cookie>();
    for (const c of this.cookies.values()) {
      const d = c.domain.replace(/^\./, "");
      const matches = c.domain.startsWith(".") ? host === d || host.endsWith("." + d) : host === d;
      // More specific domains win: sort happens implicitly because host-only
      // cookies are inserted after domain cookies below.
      if (matches) {
        const prev = out.get(c.name);
        if (!prev || prev.domain.length <= c.domain.length) out.set(c.name, c);
      }
    }
    return [...out.values()];
  }

  header(host: string): string {
    return this.forHost(host)
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
  }

  /** Apply Set-Cookie headers from a response so rotated cookies keep working. */
  absorb(host: string, setCookies: string[]) {
    for (const sc of setCookies) {
      const [pair, ...attrs] = sc.split(";");
      const eq = pair.indexOf("=");
      if (eq < 1) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let domain = host;
      let expired = false;
      for (const a of attrs) {
        const [k, v = ""] = a.split("=");
        const key = k.trim().toLowerCase();
        if (key === "domain" && v.trim()) domain = "." + v.trim().replace(/^\./, "");
        if (key === "max-age" && Number(v) <= 0) expired = true;
        if (key === "expires" && Date.parse(v) < Date.now()) expired = true;
      }
      if (expired) this.cookies.delete(`${domain}|${name}`);
      else if (value) this.set({ name, value, domain });
    }
  }

  size() {
    return this.cookies.size;
  }
}

/** Parse "a=b; c=d" into cookies scoped to .google.com. */
export function parseCookieHeader(header: string, domain = ".google.com"): Cookie[] {
  return header
    .replace(/^cookie:\s*/i, "")
    .split(/;\s*/)
    .map((p) => {
      const i = p.indexOf("=");
      return i > 0 ? { name: p.slice(0, i).trim(), value: p.slice(i + 1).trim(), domain } : null;
    })
    .filter((c): c is Cookie => !!c && !!c.name);
}

function parseCookieFile(file: string): Cookie[] {
  const text = fs.readFileSync(file, "utf8").trim();
  if (text.startsWith("[") || text.startsWith("{")) {
    const json = JSON.parse(text);
    const arr: any[] = Array.isArray(json) ? json : json.cookies ?? [];
    return arr
      .filter((c) => c && c.name)
      .map((c) => ({
        name: String(c.name),
        value: String(c.value ?? ""),
        domain: String(c.domain ?? ".google.com").startsWith(".") || c.hostOnly === false
          ? "." + String(c.domain ?? "google.com").replace(/^\./, "")
          : String(c.domain),
      }));
  }
  if (/^# (Netscape )?HTTP Cookie File/m.test(text) || text.split("\n").some((l) => l.split("\t").length >= 7)) {
    const out: Cookie[] = [];
    for (let line of text.split("\n")) {
      if (line.startsWith("#HttpOnly_")) line = line.slice(10);
      if (!line || line.startsWith("#")) continue;
      const parts = line.split("\t");
      if (parts.length < 7) continue;
      const [domain, includeSub, , , , name, value] = parts;
      out.push({ name, value: value.trim(), domain: includeSub === "TRUE" && !domain.startsWith(".") ? "." + domain : domain });
    }
    return out;
  }
  return parseCookieHeader(text);
}

// ---------------------------------------------------------------------------
// Chromium cookie store reader (macOS + Linux)
// ---------------------------------------------------------------------------

interface BrowserInfo {
  mac: string; // path under ~/Library/Application Support
  linux: string; // path under ~/.config
  keychain: string; // macOS Keychain service name
  linuxApp: string; // libsecret application name
}

const BROWSERS: Record<string, BrowserInfo> = {
  chrome: { mac: "Google/Chrome", linux: "google-chrome", keychain: "Chrome Safe Storage", linuxApp: "chrome" },
  chromium: { mac: "Chromium", linux: "chromium", keychain: "Chromium Safe Storage", linuxApp: "chromium" },
  brave: { mac: "BraveSoftware/Brave-Browser", linux: "BraveSoftware/Brave-Browser", keychain: "Brave Safe Storage", linuxApp: "brave" },
  edge: { mac: "Microsoft Edge", linux: "microsoft-edge", keychain: "Microsoft Edge Safe Storage", linuxApp: "microsoft-edge" },
  arc: { mac: "Arc/User Data", linux: "arc", keychain: "Arc Safe Storage", linuxApp: "arc" },
  vivaldi: { mac: "Vivaldi", linux: "vivaldi", keychain: "Vivaldi Safe Storage", linuxApp: "vivaldi" },
};

function browserKey(info: BrowserInfo): { key: Buffer; iterations: number } {
  if (process.platform === "darwin") {
    const pw = execFileSync("security", ["find-generic-password", "-w", "-s", info.keychain], { encoding: "utf8" }).trim();
    return { key: crypto.pbkdf2Sync(pw, "saltysalt", 1003, 16, "sha1"), iterations: 1003 };
  }
  let pw = "peanuts";
  try {
    pw = execFileSync("secret-tool", ["lookup", "application", info.linuxApp], { encoding: "utf8" }).trim() || pw;
  } catch {
    /* fall back to the v10 default password */
  }
  return { key: crypto.pbkdf2Sync(pw, "saltysalt", 1, 16, "sha1"), iterations: 1 };
}

function decryptChromium(enc: Buffer, key: Buffer, dbVersion: number, peanutsKey: Buffer): string {
  const prefix = enc.subarray(0, 3).toString();
  if (prefix !== "v10" && prefix !== "v11") return enc.toString("utf8");
  const k = prefix === "v10" && process.platform === "linux" ? peanutsKey : key;
  const decipher = crypto.createDecipheriv("aes-128-cbc", k, Buffer.alloc(16, " "));
  let out = Buffer.concat([decipher.update(enc.subarray(3)), decipher.final()]);
  // Chrome 130+ (cookie DB version >= 24) prefixes the plaintext with SHA256(host_key).
  if (dbVersion >= 24 && out.length >= 32) out = out.subarray(32);
  return out.toString("utf8");
}

export function readBrowserCookies(browser: string, profile = "Default"): Cookie[] {
  const info = BROWSERS[browser.toLowerCase()];
  if (!info) throw new Error(`Unknown browser "${browser}". Use one of: ${Object.keys(BROWSERS).join(", ")}`);
  const base =
    process.platform === "darwin"
      ? path.join(os.homedir(), "Library/Application Support", info.mac)
      : path.join(os.homedir(), ".config", info.linux);
  const candidates = [path.join(base, profile, "Network", "Cookies"), path.join(base, profile, "Cookies")];
  const dbPath = candidates.find((p) => fs.existsSync(p));
  if (!dbPath) throw new Error(`No cookie database found for ${browser} profile "${profile}" (looked in ${candidates.join(", ")})`);

  // Copy first: the live DB is locked while the browser runs.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gcmcp-"));
  const copy = path.join(tmp, "Cookies");
  fs.copyFileSync(dbPath, copy);
  for (const ext of ["-wal", "-shm"]) if (fs.existsSync(dbPath + ext)) fs.copyFileSync(dbPath + ext, copy + ext);
  try {
    const sql = (q: string) => execFileSync("sqlite3", ["-readonly", "-separator", "\t", copy, q], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    let dbVersion = 0;
    try {
      dbVersion = Number(sql("SELECT value FROM meta WHERE key='version';").trim()) || 0;
    } catch {
      /* old DB */
    }
    const rows = sql(
      "SELECT host_key, name, value, hex(encrypted_value) FROM cookies WHERE host_key LIKE '%google.com';",
    );
    const { key } = browserKey(info);
    const peanuts = crypto.pbkdf2Sync("peanuts", "saltysalt", 1, 16, "sha1");
    const out: Cookie[] = [];
    for (const line of rows.split("\n")) {
      if (!line) continue;
      const [host, name, value, hex] = line.split("\t");
      let v = value;
      if (!v && hex) {
        try {
          v = decryptChromium(Buffer.from(hex, "hex"), key, dbVersion, peanuts);
        } catch {
          continue;
        }
      }
      if (v) out.push({ name, value: v, domain: host });
    }
    return out;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function loadCookies(): CookieJar {
  const env = process.env;
  let cookies: Cookie[] = [];
  if (env.GCLASSROOM_COOKIES) cookies = parseCookieHeader(env.GCLASSROOM_COOKIES);
  else if (env.GCLASSROOM_COOKIES_FILE) cookies = parseCookieFile(env.GCLASSROOM_COOKIES_FILE);
  else if (env.GCLASSROOM_BROWSER) cookies = readBrowserCookies(env.GCLASSROOM_BROWSER, env.GCLASSROOM_BROWSER_PROFILE || "Default");
  else
    throw new Error(
      "No Google session cookies configured. Set GCLASSROOM_COOKIES (a Cookie header copied from classroom.google.com), " +
        "GCLASSROOM_COOKIES_FILE (cookies.txt / JSON export), or GCLASSROOM_BROWSER (chrome, brave, edge, arc, chromium, vivaldi).",
    );
  const jar = new CookieJar(cookies);
  if (!jar.get("SAPISID") && !jar.get("__Secure-3PAPISID"))
    throw new Error("The cookies loaded do not include SAPISID. Make sure you copied every cookie for google.com while signed in.");
  return jar;
}
