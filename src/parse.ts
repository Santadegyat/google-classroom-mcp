/**
 * Converters from Classroom's JSPB arrays to friendly JSON.
 * Field positions were mapped from live traffic of the Classroom web client.
 */

export const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** Trailing plain object that JSPB uses for sparse / high-numbered fields. */
export function sparse(arr: unknown): Record<string, any> {
  if (!Array.isArray(arr)) return {};
  const last = arr[arr.length - 1];
  return isObj(last) ? (last as Record<string, any>) : {};
}

/** Read proto field `n` (1-based) from a JSPB array, including the sparse tail. */
export function field(arr: unknown, n: number): any {
  if (!Array.isArray(arr)) return undefined;
  const v = arr[n - 1];
  if (v !== undefined && !isObj(v)) return v;
  return sparse(arr)[String(n)];
}

export const iso = (ms: unknown): string | undefined =>
  typeof ms === "number" && ms > 0 ? new Date(ms).toISOString() : typeof ms === "string" && /^\d{10,}$/.test(ms) ? new Date(Number(ms)).toISOString() : undefined;

export const b64id = (id: string) => Buffer.from(String(id)).toString("base64").replace(/=+$/, "");

/** Accept a numeric id, a base64 id from a Classroom URL, or a full Classroom URL. */
export function resolveId(input: string, which: "course" | "item" = "course"): string {
  const s = String(input).trim();
  if (/^\d+$/.test(s)) return s;
  let token = s;
  const m = s.match(/classroom\.google\.com\/(?:u\/\d+\/)?c\/([A-Za-z0-9_-]+)(?:\/[a-z]+\/([A-Za-z0-9_-]+))?/);
  if (m) token = which === "item" && m[2] ? m[2] : m[1];
  try {
    const dec = Buffer.from(token.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    if (/^\d+$/.test(dec)) return dec;
  } catch {
    /* fall through */
  }
  throw new Error(`Could not interpret "${input}" as a Classroom ${which} id. Use the numeric id or a classroom.google.com link.`);
}

export function richText(x: unknown): { text?: string; html?: string } {
  if (typeof x === "string") return { text: x };
  if (!Array.isArray(x)) return {};
  if (x[0] === "edu.rt") return { text: x[1] ?? undefined, html: Array.isArray(x[4]) ? x[4][1] ?? undefined : undefined };
  for (const y of x) {
    const r = richText(y);
    if (r.text || r.html) return r;
  }
  return {};
}

const prune = <T extends Record<string, any>>(o: T): T => {
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null || (Array.isArray(o[k]) && !o[k].length)) delete o[k];
  return o;
};

// ---------------------------------------------------------------------------

export function course(c: any[], authuser = 0) {
  const id = c?.[0]?.[0];
  const sp = sparse(c);
  return prune({
    id,
    name: c[5],
    section: c[8],
    room: c[14],
    state: c[20] === 1 ? "ACTIVE" : c[20] === 2 ? "ARCHIVED" : c[20] != null ? `STATE_${c[20]}` : undefined,
    ownerId: c[6]?.[0]?.[0],
    color: Array.isArray(c[9]) ? c[9][1] : undefined,
    created: iso(c[1]),
    updated: iso(c[2]),
    calendarUrl: c[23],
    link: id ? `https://classroom.google.com/u/${authuser}/c/${b64id(id)}` : undefined,
    studentIds: Array.isArray(sp["8"]) ? sp["8"].map((u: any) => u?.[0]).filter(Boolean) : undefined,
    teacherIds: Array.isArray(sp["22"]) ? sp["22"].map((u: any) => u?.[0]).filter(Boolean) : undefined,
  });
}

export interface User {
  id?: string;
  name?: string;
  email?: string;
  photo?: string;
}

export interface Material {
  title?: string;
  type?: string;
  driveFileId?: string;
  url?: string;
  mimeType?: string;
  thumbnail?: string;
  detail?: string;
  materialId?: string;
}

export function user(u: any[]): User {
  const photo = u?.[4];
  return prune({
    id: u?.[0]?.[0],
    name: u?.[1],
    email: u?.[2],
    photo: typeof photo === "string" ? (photo.startsWith("//") ? "https:" + photo : photo) : undefined,
  });
}

export const MATERIAL_TYPES: Record<number, string> = { 1: "youtube", 2: "drive_file", 4: "link", 7: "form" };

export function material(tr: any[]): Material | undefined {
  if (!Array.isArray(tr)) return undefined;
  const type = tr[3];
  const t = MATERIAL_TYPES[type] ?? (type != null ? `type_${type}` : undefined);
  return prune({
    title: tr[0],
    type: t,
    driveFileId: type === 2 ? tr[2] : undefined,
    url: tr[6] ?? (typeof tr[2] === "string" && /^https?:/.test(tr[2]) ? tr[2] : undefined),
    mimeType: tr[4],
    thumbnail: typeof tr[5] === "string" ? tr[5].replace("={size}", "") : undefined,
    detail: tr[14] && typeof tr[14] !== "object" ? tr[14] : undefined,
    materialId: tr[17],
  });
}

export const ITEM_KINDS: Record<number, string> = { 2: "assignment", 3: "announcement", 5: "question", 7: "material" };

export function streamItem(raw: any[], authuser = 0) {
  const kindNo = raw?.[0];
  const payload = ((raw ?? []).slice(1).find((x: unknown) => x != null) ?? []) as any[];
  const base: any[] = payload[0] ?? [];
  const id = base?.[0]?.[0];
  const courseId = base?.[0]?.[1]?.[0];
  const body = Array.isArray(base[27]) ? base[27][0] : undefined;
  const rt = richText(body?.[6]);
  const kind = ITEM_KINDS[kindNo] ?? `kind_${kindNo}`;
  const g = kindNo === 2 || kindNo === 5 ? payload[1] : undefined;
  const pathPart = kind === "announcement" ? "p" : kind === "material" ? "m" : "a";
  const out: Record<string, any> = {
    kind,
    id,
    courseId,
    title: base[5] || undefined,
    text: rt.text,
    state: base[8] === 2 ? "PUBLISHED" : base[8] === 1 ? "DRAFT" : base[8] != null ? `STATE_${base[8]}` : undefined,
    creatorId: base[4]?.[0],
    created: iso(base[1]),
    updated: iso(base[2]),
    published: iso(base[10]),
    topicId: base[14]?.[0]?.[0],
    due: Array.isArray(g) ? iso(g[0]) : undefined,
    maxPoints: Array.isArray(g) && typeof g[3] === "number" ? g[3] : undefined,
    attachmentCount: Array.isArray(body?.[4]) ? body[4].length : undefined,
    link:
      id && courseId
        ? `https://classroom.google.com/u/${authuser}/c/${b64id(courseId)}/${pathPart}/${b64id(id)}${pathPart === "p" ? "" : "/details"}`
        : undefined,
  };
  if (kindNo === 2 && Array.isArray(payload[2])) out.workFolderUrl = payload[2][2];
  if (kindNo === 5 && Array.isArray(payload[2])) {
    const q = payload[2];
    out.question = prune({
      type: q[0] === 1 ? "SHORT_ANSWER" : q[0] === 2 ? "MULTIPLE_CHOICE" : q[0],
      choices: Array.isArray(q[1]) ? q[1].map((c: any) => (Array.isArray(c) ? c.find((x: any) => typeof x === "string") ?? c : c)) : undefined,
    });
  }
  return prune(out);
}

export const SUBMISSION_STATES: Record<number, string> = {
  2: "TURNED_IN",
  3: "RETURNED",
  4: "CREATED",
  5: "RECLAIMED_BY_STUDENT",
  6: "NEW",
};
export const WORK_STATUS: Record<number, string> = { 1: "ASSIGNED", 2: "MISSING" };

export function submission(s: any[]) {
  const key = s?.[0];
  const ans = s?.[16];
  const status = s?.[20];
  return prune({
    userId: key?.[0],
    itemId: key?.[1]?.[0],
    courseId: key?.[1]?.[1]?.[0],
    state: SUBMISSION_STATES[s?.[5]] ?? (s?.[5] != null ? `STATE_${s[5]}` : undefined),
    status: status == null ? undefined : WORK_STATUS[status] ?? (status >= 3 ? "DONE" : `STATUS_${status}`),
    statusCode: status,
    updated: iso(s?.[2]),
    turnedIn: iso(s?.[21]),
    attachments: Array.isArray(s?.[4]) ? s[4].map(material) : undefined,
    answer: Array.isArray(ans) && (ans[1] != null || ans[2] != null) ? (ans[2] ?? ans[1]) : undefined,
  });
}

export function comment(c: any[]) {
  const key = c?.[0];
  const rt = richText(c?.[11]);
  return prune({
    id: key?.[0],
    itemId: key?.[1]?.[0],
    courseId: key?.[1]?.[1]?.[0],
    visibility: key?.[3] === 3 ? "PRIVATE" : key?.[3] === 2 ? "CLASS" : key?.[3],
    authorId: c?.[4]?.[0],
    created: iso(c?.[1]),
    updated: iso(c?.[2]),
    text: rt.text,
  });
}

export function topic(t: any[]) {
  return prune({ id: t?.[0]?.[0], courseId: t?.[0]?.[1]?.[0], name: t?.[1], updated: iso(t?.[2]) });
}
