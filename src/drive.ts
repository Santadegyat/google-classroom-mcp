/**
 * Google Drive access with the same browser session.
 *
 * googleapis.com rejects cookie auth from a foreign origin ("Origin doesn't
 * match Host for XD3"), but clients6.google.com — the host the Classroom web
 * app itself uses — accepts SAPISIDHASH + cookies + the web client's API key.
 */
import { ORIGIN, Transport } from "./http.js";

const HOST = "https://clients6.google.com";

export const EXPORT_DEFAULTS: Record<string, { mime: string; ext: string }> = {
  "application/vnd.google-apps.document": { mime: "text/plain", ext: "txt" },
  "application/vnd.google-apps.spreadsheet": { mime: "text/csv", ext: "csv" },
  "application/vnd.google-apps.presentation": { mime: "text/plain", ext: "txt" },
  "application/vnd.google-apps.drawing": { mime: "image/png", ext: "png" },
  "application/vnd.google-apps.script": { mime: "application/vnd.google-apps.script+json", ext: "json" },
};

export const EXPORT_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/csv": "csv",
  "text/html": "html",
  "text/markdown": "md",
  "image/png": "png",
  "image/jpeg": "jpg",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/zip": "zip",
};

export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  webViewLink?: string;
  owners?: { displayName?: string }[];
  parents?: string[];
  capabilities?: Record<string, boolean>;
}

export class DriveClient {
  constructor(
    private transport: Transport,
    private authHeader: () => string,
    private apiKey: () => Promise<string>,
    private authuser = 0,
  ) {}

  private async headers(extra: Record<string, string> = {}) {
    return {
      authorization: this.authHeader(),
      "x-goog-authuser": String(this.authuser),
      origin: ORIGIN,
      "x-origin": ORIGIN,
      referer: ORIGIN + "/",
      ...extra,
    };
  }

  private async url(path: string, params: Record<string, string> = {}) {
    const qs = new URLSearchParams({ ...params, key: await this.apiKey() });
    return `${HOST}${path}?${qs}`;
  }

  private async check(res: { status: number; text(): Promise<string> }, what: string) {
    if (res.status >= 200 && res.status < 300) return;
    const body = await res.text();
    let msg = body.slice(0, 400);
    try {
      msg = JSON.parse(body).error?.message ?? msg;
    } catch {
      /* not JSON */
    }
    throw new Error(`Drive ${what} failed (HTTP ${res.status}): ${msg}`);
  }

  async metadata(fileId: string): Promise<DriveFile> {
    const res = await this.transport({
      method: "GET",
      url: await this.url(`/drive/v3/files/${encodeURIComponent(fileId)}`, {
        fields: "id,name,mimeType,size,modifiedTime,webViewLink,owners(displayName),parents,capabilities(canDownload,canEdit)",
        supportsAllDrives: "true",
      }),
      headers: await this.headers(),
    });
    await this.check(res, "metadata");
    return JSON.parse(await res.text());
  }

  async list(folderId: string, pageToken?: string) {
    const res = await this.transport({
      method: "GET",
      url: await this.url(`/drive/v3/files`, {
        q: `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`,
        fields: "nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink)",
        pageSize: "200",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
        ...(pageToken ? { pageToken } : {}),
      }),
      headers: await this.headers(),
    });
    await this.check(res, "list");
    return JSON.parse(await res.text()) as { files: DriveFile[]; nextPageToken?: string };
  }

  /** Download raw bytes; Google-native files are exported (to `exportMime` or a sensible default). */
  async download(fileId: string, exportMime?: string): Promise<{ meta: DriveFile; bytes: Uint8Array; mimeType: string }> {
    const meta = await this.metadata(fileId);
    const native = meta.mimeType.startsWith("application/vnd.google-apps.");
    let res;
    let mimeType = meta.mimeType;
    if (native) {
      mimeType = exportMime ?? EXPORT_DEFAULTS[meta.mimeType]?.mime ?? "application/pdf";
      res = await this.transport({
        method: "GET",
        url: await this.url(`/drive/v3/files/${encodeURIComponent(fileId)}/export`, { mimeType }),
        headers: await this.headers(),
      });
    } else {
      res = await this.transport({
        method: "GET",
        url: await this.url(`/drive/v3/files/${encodeURIComponent(fileId)}`, {
          alt: "media",
          supportsAllDrives: "true",
          acknowledgeAbuse: "false",
        }),
        headers: await this.headers(),
      });
    }
    await this.check(res, native ? "export" : "download");
    return { meta, bytes: await res.bytes(), mimeType: native ? mimeType : res.contentType.split(";")[0] || meta.mimeType };
  }

  /** Multipart upload into the user's Drive (optionally into a folder). */
  async upload(name: string, mimeType: string, data: Uint8Array, parentId?: string): Promise<DriveFile> {
    const boundary = "gcmcp" + Math.random().toString(36).slice(2);
    const metaJson = JSON.stringify({ name, mimeType, ...(parentId ? { parents: [parentId] } : {}) });
    const enc = new TextEncoder();
    const head = enc.encode(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metaJson}\r\n` +
        `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`,
    );
    const tail = enc.encode(`\r\n--${boundary}--\r\n`);
    const body = new Uint8Array(head.length + data.length + tail.length);
    body.set(head, 0);
    body.set(data, head.length);
    body.set(tail, head.length + data.length);
    const res = await this.transport({
      method: "POST",
      url: await this.url(`/upload/drive/v3/files`, {
        uploadType: "multipart",
        supportsAllDrives: "true",
        fields: "id,name,mimeType,size,webViewLink,parents",
      }),
      headers: await this.headers({ "content-type": `multipart/related; boundary=${boundary}` }),
      body,
    });
    await this.check(res, "upload");
    return JSON.parse(await res.text());
  }
}

/** Pull a Drive file id out of a raw id or any drive/docs URL. */
export function driveId(input: string): string {
  const s = input.trim();
  const m =
    s.match(/\/d\/([A-Za-z0-9_-]{10,})/) ??
    s.match(/[?&]id=([A-Za-z0-9_-]{10,})/) ??
    s.match(/\/folders\/([A-Za-z0-9_-]{10,})/);
  return m ? m[1] : s;
}
