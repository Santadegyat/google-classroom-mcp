/**
 * Student-side Google Classroom operations built on the web client's RPCs.
 */
import { ClassroomClient, num } from "./client.js";
import { DriveClient } from "./drive.js";
import * as M from "./masks.js";
import * as P from "./parse.js";

export type Id = string;
type N = number | bigint;

const page = (limit: number, token?: string | null) => [limit, token ?? null, 1, 0];
const nextToken = (data: any): string | undefined => (data?.[1]?.[0] ? data?.[1]?.[1]?.[0] ?? undefined : undefined);

export type TodoStatus = "assigned" | "missing" | "done";
const TODO_FILTER: Record<TodoStatus, number[]> = {
  assigned: [1],
  missing: [2],
  done: [3, 4, 5, 6, 7, 8, 9, 10, 11],
};

/** Build a Classroom "material" (attachment) for a link. */
export function linkMaterial(url: string): any[] {
  const u = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `http://${url}`;
  return [null, null, u, 4];
}

/** Build a Classroom "material" for a Drive file. */
export function driveMaterial(fileId: string, name: string, mimeType: string, url?: string): any[] {
  const m: any[] = new Array(15).fill(null);
  m[0] = name;
  m[2] = fileId;
  m[3] = 2;
  m[4] = mimeType;
  m[6] = url ?? `https://drive.google.com/file/d/${fileId}/view?usp=drive_web`;
  m[14] = [null, 2];
  return m;
}

export class Classroom {
  private users = new Map<string, P.User>();

  constructor(
    public readonly rpc: ClassroomClient,
    public readonly drive: DriveClient,
  ) {}

  get authuser() {
    return this.rpc.authuser;
  }

  async me(): Promise<string> {
    return this.rpc.me();
  }

  // ----------------------------------------------------------------- courses

  async listCourses(opts: { includeArchived?: boolean } = {}) {
    const out: ReturnType<typeof P.course>[] = [];
    let token: string | undefined;
    for (let i = 0; i < 20; i++) {
      const data = await this.rpc.rpc("gXtzob", [
        page(100, token),
        M.MASK_COURSE_LIST,
        [[null, [[1]]], null, null, [1, 2, 3], null, null, [1, 2]],
      ]);
      for (const c of data?.[2] ?? []) out.push(P.course(c, this.authuser));
      token = nextToken(data);
      if (!token) break;
    }
    return opts.includeArchived ? out : out.filter((c) => c.state !== "ARCHIVED");
  }

  async getCourse(courseId: Id, withRoster = false) {
    const data = await this.rpc.rpc("gXtzob", [
      [null, null, 1, 0],
      withRoster ? M.MASK_COURSE_ROSTER : M.MASK_COURSE_LIST,
      [null, [[num(courseId)]], null, null, null, null, [1, 2]],
    ]);
    const c = data?.[2]?.[0];
    if (!c) throw new Error(`Course ${courseId} not found (or you are not a member).`);
    return P.course(c, this.authuser);
  }

  async getUsers(ids: Id[]) {
    const want = [...new Set(ids.filter(Boolean))].filter((id) => !this.users.has(id));
    for (let i = 0; i < want.length; i += 100) {
      const chunk = want.slice(i, i + 100);
      const data = await this.rpc.rpc("UG41I", [
        [null, null, 1, 0],
        M.MASK_USER,
        [[null, chunk.map((u) => [null, [num(u)]])]],
      ]);
      for (const u of data?.[2] ?? []) {
        const parsed = P.user(u);
        if (parsed.id) this.users.set(parsed.id, parsed);
      }
    }
    return ids.map((id): P.User => this.users.get(id) ?? { id });
  }

  async userName(id?: string) {
    if (!id) return undefined;
    return (await this.getUsers([id]))[0]?.name;
  }

  async people(courseId: Id) {
    const c = await this.getCourse(courseId, true);
    const teachers = await this.getUsers(c.teacherIds ?? []);
    const students = await this.getUsers(c.studentIds ?? []);
    return { courseId, teachers, students };
  }

  async courseMembership(courseId: Id) {
    const me = await this.me();
    const data = await this.rpc.rpc("O1Xqee", [[null, null, 1, 0], M.MASK_COURSE_USER, [null, [[[num(courseId)], [num(me)]]]]]);
    const cu = data?.[2]?.[0];
    if (!cu) throw new Error(`No membership found for you in course ${courseId}.`);
    const roles: Record<number, string> = { 1: "OWNER", 2: "TEACHER", 3: "STUDENT" };
    return {
      courseId,
      userId: me,
      role: roles[cu[1]] ?? cu[1],
      driveFolderId: cu[2]?.[0],
      driveFolderUrl: cu[2]?.[2],
    };
  }

  async topics(courseId: Id) {
    const data = await this.rpc.rpc("ZZFlc", [page(100), M.MASK_TOPIC, [[[[num(courseId)]]]], 2]);
    return (data?.[2] ?? []).map(P.topic);
  }

  async gradebookSettings(courseId: Id) {
    return this.rpc.rpc("gkSD8b", [[1, 1, 1, 1, 1], [[num(courseId)]]]);
  }

  // ------------------------------------------------------------ stream items

  async queryItems(filter: any[], limit = 30, pageToken?: string) {
    const data = await this.rpc.rpc("pONvgf", [page(limit, pageToken), M.MASK_STREAM_ITEM, [filter]]);
    const raw: any[] = data?.[2] ?? [];
    return { raw, items: raw.map((r) => P.streamItem(r, this.authuser)), nextPageToken: nextToken(data) };
  }

  stream(courseId: Id, limit?: number, pageToken?: string) {
    return this.queryItems([[2, 3], [[num(courseId)]], null, [2]], limit, pageToken);
  }

  /**
   * Classwork page query (ClassworkQuery). The web client asks once for items
   * with no topic (topicId null) and once per topic.
   */
  async classworkSection(courseId: Id, topicId: Id | null, limit = 30, pageToken?: string) {
    const cid = num(courseId);
    const data = await this.rpc.rpc("dpT4Vd", [
      page(limit, pageToken),
      [cid],
      topicId ? [String(topicId), [cid]] : null,
      topicId ? 0 : 1,
      2,
      M.MASK_STREAM_ITEM,
    ]);
    const raw: any[] = data?.[2] ?? [];
    return { raw, items: raw.map((r) => P.streamItem(r, this.authuser)), nextPageToken: nextToken(data) };
  }

  todo(courseIds: Id[], status: TodoStatus, limit?: number, pageToken?: string) {
    const f: any[] = [null, courseIds.map((c) => [num(c)]), [2, 5], [2]];
    f[14] = TODO_FILTER[status];
    return this.queryItems(f, limit, pageToken);
  }

  dueBetween(courseIds: Id[], fromMs: number, toMs: number, limit?: number, pageToken?: string) {
    return this.queryItems([null, courseIds.map((c) => [num(c)]), [2, 5], [2], null, [[fromMs, toMs]]], limit, pageToken);
  }

  async myWork(courseId: Id, limit?: number, pageToken?: string) {
    const f: any[] = [[2], [[num(courseId)]], [2, 5], [2]];
    f[13] = [[num(await this.me())]];
    return this.queryItems(f, limit, pageToken);
  }

  async lookupItems(courseId: Id, itemIds: Id[]) {
    const data = await this.rpc.rpc("tQShAc", [itemIds.map((i) => [num(i), [num(courseId)]]), M.MASK_STREAM_ITEM]);
    const raw: any[] = (data?.[1] ?? []).map((e: any) => e?.[2]).filter(Boolean);
    return { raw, items: raw.map((r) => P.streamItem(r, this.authuser)) };
  }

  async materials(courseId: Id, itemId: Id) {
    const data = await this.rpc.rpc("t51ITc", [[null, null, 1, 0], [[num(itemId), [num(courseId)]]], M.MASK_MATERIALS]);
    return (data?.[1] ?? []).map((e: any) => P.material(e?.[0])).filter(Boolean);
  }

  async addOns(courseId: Id, itemId: Id) {
    return this.rpc.rpc("cCzVwf", [page(100), null, M.MASK_ADDONS, [[num(itemId), [num(courseId)]]]]);
  }

  // ------------------------------------------------------------- submissions

  async submissionsRaw(courseId: Id, itemIds: Id[]): Promise<any[]> {
    const me = num(await this.me());
    const data = await this.rpc.rpc("Zj93ge", [
      [null, null, 1, 0],
      M.MASK_SUBMISSION,
      [null, null, itemIds.map((i) => [me, [num(i), [num(courseId)]]])],
      1,
    ]);
    return data?.[2] ?? [];
  }

  async submission(courseId: Id, itemId: Id) {
    const raw = (await this.submissionsRaw(courseId, [itemId]))[0];
    return { raw, submission: raw ? P.submission(raw) : undefined };
  }

  // ---------------------------------------------------------------- comments

  private async queryComments(filter: any[]) {
    const out: any[] = [];
    let token: string | undefined;
    for (let i = 0; i < 20; i++) {
      const data = await this.rpc.rpc("sLc6hf", [page(100, token), M.MASK_COMMENT, filter]);
      out.push(...(data?.[2] ?? []));
      token = nextToken(data);
      if (!token) break;
    }
    return out;
  }

  async classComments(courseId: Id, itemId: Id) {
    const raw = await this.queryComments([[null, null, [2, 3]], [[num(itemId), [num(courseId)]]], null, null, [[2]]]);
    return this.withAuthors(raw.map(P.comment));
  }

  async privateComments(courseId: Id, itemId: Id) {
    const me = num(await this.me());
    const key = [[me, [num(itemId), [num(courseId)]]]];
    const seen = new Map<string, any>();
    // The web client issues this query with both visibility filters; merge them.
    for (const vis of [[1], [2]]) {
      try {
        for (const c of await this.queryComments([[null, null, [2, 3]], null, null, key, [vis]])) {
          const p = P.comment(c);
          if (p.id && !seen.has(p.id)) seen.set(p.id, p);
        }
      } catch (e) {
        if (vis[0] === 1) throw e;
      }
    }
    return this.withAuthors([...seen.values()].sort((a, b) => String(a.created).localeCompare(String(b.created))));
  }

  private async withAuthors<T extends { authorId?: string }>(list: T[]) {
    const users = await this.getUsers(list.map((c) => c.authorId!).filter(Boolean));
    const byId = new Map(users.map((u) => [u.id, u]));
    return list.map((c) => ({ ...c, author: c.authorId ? byId.get(c.authorId)?.name : undefined }));
  }

  // ------------------------------------------------------------------ writes

  private async commentKey(courseId: Id, itemId: Id, visibility: "class" | "private", commentId?: Id) {
    const item = [num(itemId), [num(courseId)]];
    if (visibility === "class") return [commentId ? num(commentId) : null, item, null, 2];
    return [commentId ? num(commentId) : null, null, [num(await this.me()), item], 3];
  }

  async postComment(courseId: Id, itemId: Id, visibility: "class" | "private", text: string) {
    const ut = await this.commentKey(courseId, itemId, visibility);
    const bt = [ut, null, null, null, [num(await this.me())], text];
    const data = await this.rpc.rpc("jOFnxd", [[2], [[ut, bt]]]);
    return { ok: true, response: data };
  }

  async editComment(courseId: Id, itemId: Id, visibility: "class" | "private", commentId: Id, text: string) {
    const ut = await this.commentKey(courseId, itemId, visibility, commentId);
    const bt = [ut, null, null, null, [num(await this.me())], text];
    const data = await this.rpc.rpc("jOFnxd", [[3], [[ut, bt, [true]]]]);
    return { ok: true, response: data };
  }

  async deleteComment(courseId: Id, itemId: Id, visibility: "class" | "private", commentId: Id) {
    const ut = await this.commentKey(courseId, itemId, visibility, commentId);
    const data = await this.rpc.rpc("jOFnxd", [[4], [[ut]]]);
    return { ok: true, response: data };
  }

  private async subKey(courseId: Id, itemId: Id): Promise<any[]> {
    return [num(await this.me()), [num(itemId), [num(courseId)]]];
  }

  private async writeSubmission(courseId: Id, itemId: Id, ct: (tt: any[]) => any[], mask: any[]) {
    const tt = await this.subKey(courseId, itemId);
    const data = await this.rpc.rpc("CVt8yf", [[3], [[tt, ct(tt), mask]]]);
    const after = await this.submission(courseId, itemId).catch(() => undefined);
    return { ok: true, submission: after?.submission, response: data };
  }

  /** Turn in an assignment / mark it done (state TURNED_IN). */
  turnIn(courseId: Id, itemId: Id) {
    return this.writeSubmission(courseId, itemId, (tt) => [tt, null, null, null, null, 2], [true]);
  }

  /** Unsubmit (state RECLAIMED_BY_STUDENT). */
  unsubmit(courseId: Id, itemId: Id) {
    return this.writeSubmission(courseId, itemId, (tt) => [tt, null, null, null, null, 5], [true]);
  }

  async setAttachments(courseId: Id, itemId: Id, materials: any[]) {
    return this.writeSubmission(courseId, itemId, (tt) => [tt, null, null, null, materials], [null, true]);
  }

  async currentAttachments(courseId: Id, itemId: Id): Promise<any[]> {
    const { raw } = await this.submission(courseId, itemId);
    if (!raw) throw new Error("No submission exists for you on this item (is it an assignment assigned to you?).");
    return Array.isArray(raw[4]) ? raw[4] : [];
  }

  async addAttachments(courseId: Id, itemId: Id, add: any[]) {
    const existing = await this.currentAttachments(courseId, itemId);
    return this.setAttachments(courseId, itemId, [...existing, ...add]);
  }

  async removeAttachment(courseId: Id, itemId: Id, match: string) {
    const existing = await this.currentAttachments(courseId, itemId);
    const keep = existing.filter((m) => {
      const p: P.Material = P.material(m) ?? {};
      return ![p.materialId, p.driveFileId, p.url, p.title].includes(match);
    });
    if (keep.length === existing.length)
      throw new Error(`No attachment matched "${match}". Current: ${JSON.stringify(existing.map(P.material))}`);
    return this.setAttachments(courseId, itemId, keep);
  }

  /** Answer a question post (short answer or multiple choice) and turn it in. */
  async answerQuestion(courseId: Id, itemId: Id, answer: string, kind: "short_answer" | "multiple_choice") {
    const answerObj = kind === "multiple_choice" ? [null, answer] : [null, null, answer];
    return this.writeSubmission(
      courseId,
      itemId,
      (tt) => {
        const ct: any[] = new Array(33).fill(null);
        ct[0] = tt;
        ct[5] = 2;
        ct[16] = answerObj;
        ct[32] = 1;
        return ct;
      },
      [true, null, null, null, null, null, null, [true], null, null, null, null, true],
    );
  }

  async joinWithCode(code: string) {
    const me = num(await this.me());
    const enrol = [null, null, null, null, null, null, null, [[me]]];
    return this.rpc.rpc("lNyLS", [[3], [[null, enrol, [null, null, 2], code.trim()]]]);
  }

  async acceptInvite(courseId: Id) {
    return this.rpc.rpc("OT9iRe", [[num(courseId)]]);
  }

  async leaveCourse(courseId: Id) {
    const me = num(await this.me());
    const enrol = [null, null, null, null, null, null, null, [[me]]];
    return this.rpc.rpc("lNyLS", [[3], [[[num(courseId)], enrol, [null, null, 3]]]]);
  }

  /** Fetch every classwork item in a course (all topics + no topic), up to `capPerSection` each. */
  async allClasswork(courseId: Id, capPerSection = 200) {
    const topics = await this.topics(courseId);
    const sections: { topicId?: string; topic?: string; items: ReturnType<typeof P.streamItem>[]; more: boolean }[] = [];
    for (const t of [{ id: undefined as string | undefined, name: undefined as string | undefined }, ...topics]) {
      const items: ReturnType<typeof P.streamItem>[] = [];
      let token: string | undefined;
      do {
        const r = await this.classworkSection(courseId, t.id ?? null, 50, token);
        items.push(...r.items);
        token = r.nextPageToken;
      } while (token && items.length < capPerSection);
      sections.push({ topicId: t.id, topic: t.name, items, more: !!token });
    }
    return sections;
  }
}

export type { N };
