/**
 * MCP tool definitions: everything a student can do in Google Classroom.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { Classroom, driveMaterial, linkMaterial, TodoStatus } from "./classroom.js";
import { driveId, EXPORT_EXT } from "./drive.js";
import { officeToText } from "./office.js";
import { resolveId } from "./parse.js";

type Content =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };

const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });

const READ = { readOnlyHint: true, openWorldHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, openWorldHint: true } as const;
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, openWorldHint: true } as const;

const UNVERIFIED =
  " NOTE: the request format for this write was derived from the Classroom web client's code and has not been verified against a live account; check the result.";

const MIME_BY_EXT: Record<string, string> = {
  pdf: "application/pdf",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  html: "text/html",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  mp4: "video/mp4",
  mp3: "audio/mpeg",
  zip: "application/zip",
  py: "text/x-python",
  js: "text/javascript",
  java: "text/x-java",
  c: "text/x-c",
  cpp: "text/x-c++",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
};

const s = {
  course: z
    .string()
    .describe("Course: numeric id, a classroom.google.com/c/... link, or (part of) the class name"),
  courseOpt: z
    .string()
    .optional()
    .describe("Course id, link or name. Optional when `item` is a full Classroom link (the course is read from it)"),
  item: z.string().describe("Post/assignment id, or its classroom.google.com link"),
  limit: z.number().int().min(1).max(100).optional().describe("Max items to return (default 30)"),
  pageToken: z.string().optional().describe("nextPageToken from a previous call"),
  file: z.string().describe("Drive file id or any drive.google.com / docs.google.com link"),
  raw: z.boolean().optional().describe("Also return the raw Classroom JSPB arrays (for fields this server does not decode yet, e.g. grades)"),
};

function downloadDir() {
  return process.env.GCLASSROOM_DOWNLOAD_DIR || path.join(os.homedir(), "Downloads", "classroom-mcp");
}

function safeName(n: string) {
  return n.replace(/[\/\\:*?"<>|\x00-\x1f]/g, "_").slice(0, 180) || "file";
}

export function registerTools(server: McpServer, cr: Classroom) {
  // Accept ids, links, or (unique) course names.
  async function courseId(input: string | undefined, item?: string): Promise<string> {
    const src = input ?? item;
    if (!src) throw new Error("A course is required.");
    try {
      return resolveId(src, "course");
    } catch {
      if (!input) throw new Error("A course is required (could not read one from the item link).");
    }
    const q = input.toLowerCase();
    const courses = await cr.listCourses({ includeArchived: true });
    const hits = courses.filter((c) => `${c.name ?? ""} ${c.section ?? ""}`.toLowerCase().includes(q));
    const exact = hits.filter((c) => (c.name ?? "").toLowerCase() === q);
    const pick = exact.length === 1 ? exact : hits;
    if (pick.length === 1) return pick[0].id!;
    if (!pick.length) throw new Error(`No class matches "${input}". Use list_courses to see your classes.`);
    throw new Error(`"${input}" matches several classes: ${pick.map((c) => `${c.name} [${c.id}]`).join(", ")}`);
  }
  const itemId = (item: string) => resolveId(item, "item");

  async function itemCtx(a: { course?: string; item: string }) {
    return { cid: await courseId(a.course, a.item), iid: itemId(a.item) };
  }

  function tool<Shape extends z.ZodRawShape>(
    name: string,
    title: string,
    description: string,
    shape: Shape,
    annotations: Record<string, boolean>,
    fn: (args: z.objectOutputType<Shape, z.ZodTypeAny>) => Promise<any>,
  ) {
    server.registerTool(
      name,
      { title, description, inputSchema: shape, annotations: { title, ...annotations } },
      (async (args: any) => {
        try {
          const r = await fn(args);
          if (r && Array.isArray(r.content)) return r;
          return json(r);
        } catch (e: any) {
          return { isError: true, content: [{ type: "text", text: `Error: ${e?.message ?? String(e)}` }] };
        }
      }) as any,
    );
  }

  // ======================================================================
  // Account & classes
  // ======================================================================

  tool("whoami", "Who am I", "Show the signed-in Classroom account (user id, name, email).", {}, READ, async () => {
    const s = await cr.rpc.getSession();
    const [u] = await cr.getUsers([s.userId]);
    return { userId: s.userId, name: u?.name, email: u?.email ?? s.email, photo: u?.photo, authuser: cr.authuser };
  });

  tool(
    "list_courses",
    "List classes",
    "List the classes you are enrolled in (id, name, section, room, teacher/owner id, link).",
    { include_archived: z.boolean().optional().describe("Include archived classes (default false)") },
    READ,
    async (a) => cr.listCourses({ includeArchived: a.include_archived }),
  );

  tool(
    "get_course",
    "Get class details",
    "Details for one class, including your class Drive folder and the teacher names.",
    { course: s.course },
    READ,
    async (a) => {
      const cid = await courseId(a.course);
      const c = await cr.getCourse(cid, true);
      const membership = await cr.courseMembership(cid).catch(() => undefined);
      const teachers = await cr.getUsers(c.teacherIds ?? []);
      const { studentIds, teacherIds, ...rest } = c;
      return { ...rest, teachers, studentCount: studentIds?.length, myRole: membership?.role, myDriveFolder: membership?.driveFolderUrl };
    },
  );

  tool(
    "list_course_people",
    "List class people",
    "List the teachers and classmates in a class (names; emails when Classroom exposes them).",
    { course: s.course },
    READ,
    async (a) => cr.people(await courseId(a.course)),
  );

  tool("list_topics", "List topics", "List the classwork topics of a class.", { course: s.course }, READ, async (a) =>
    cr.topics(await courseId(a.course)),
  );

  // ======================================================================
  // Stream / classwork / to-do
  // ======================================================================

  tool(
    "get_stream",
    "Read class stream",
    "Read the class stream: announcements and posts, newest first, with full text.",
    { course: s.course, limit: s.limit, page_token: s.pageToken },
    READ,
    async (a) => {
      const r = await cr.stream(await courseId(a.course), a.limit ?? 30, a.page_token);
      return { items: await withCreators(r.items), nextPageToken: r.nextPageToken };
    },
  );

  tool(
    "list_classwork",
    "List classwork",
    "List the Classwork page of a class: assignments, questions and materials grouped by topic. Pass `topic` to page through one topic (use topic \"none\" for items with no topic).",
    {
      course: s.course,
      topic: z.string().optional().describe('Topic id, (part of) its name, or "none". Omit for every topic'),
      kind: z.enum(["assignment", "question", "material"]).optional().describe("Only this kind of post"),
      limit: z.number().int().min(1).max(100).optional().describe("Max items per topic (default 20)"),
      page_token: s.pageToken.describe("nextPageToken from a previous call (only together with `topic`)"),
    },
    READ,
    async (a) => {
      const cid = await courseId(a.course);
      const topics = await cr.topics(cid);
      const limit = a.limit ?? 20;
      const keep = (x: any) => !a.kind || x.kind === a.kind;
      if (a.topic) {
        let t: any;
        if (a.topic.toLowerCase() !== "none") {
          t =
            topics.find((t: any) => t.id === a.topic) ??
            topics.find((t: any) => t.name?.toLowerCase() === a.topic!.toLowerCase()) ??
            topics.find((t: any) => t.name?.toLowerCase().includes(a.topic!.toLowerCase()));
          if (!t) throw new Error(`No topic matches "${a.topic}". Topics: ${topics.map((t: any) => t.name).join(", ")}`);
        }
        const r = await cr.classworkSection(cid, t?.id ?? null, limit, a.page_token);
        return { topicId: t?.id, topic: t?.name ?? "(no topic)", items: r.items.filter(keep), nextPageToken: r.nextPageToken };
      }
      const sections = [];
      for (const t of [undefined, ...topics] as any[]) {
        const r = await cr.classworkSection(cid, t?.id ?? null, limit);
        const items = r.items.filter(keep);
        if (items.length || r.nextPageToken)
          sections.push({ topicId: t?.id, topic: t?.name ?? "(no topic)", items, nextPageToken: r.nextPageToken });
      }
      return { sections };
    },
  );

  tool(
    "list_todo",
    "List to-do",
    "Your to-do list across classes (or one class): assigned, missing, or done work.",
    {
      status: z.enum(["assigned", "missing", "done"]).optional().describe("Default: assigned"),
      course: s.course.optional(),
      limit: s.limit,
      page_token: s.pageToken,
    },
    READ,
    async (a) => {
      const cids = a.course ? [await courseId(a.course)] : (await cr.listCourses()).map((c) => c.id!);
      if (!cids.length) return { items: [] };
      const r = await cr.todo(cids, (a.status ?? "assigned") as TodoStatus, a.limit ?? 30, a.page_token);
      return { items: await withCourseNames(r.items), nextPageToken: r.nextPageToken };
    },
  );

  tool(
    "list_due_work",
    "List work due in a date range",
    "Calendar view: work due between two dates, across all classes or one class.",
    {
      from: z.string().describe("Start date/time (ISO 8601, e.g. 2026-12-01)"),
      to: z.string().describe("End date/time (ISO 8601)"),
      course: s.course.optional(),
      limit: s.limit,
    },
    READ,
    async (a) => {
      const from = Date.parse(a.from);
      const to = Date.parse(a.to);
      if (Number.isNaN(from) || Number.isNaN(to)) throw new Error("from/to must be valid dates");
      const cids = a.course ? [await courseId(a.course)] : (await cr.listCourses()).map((c) => c.id!);
      const items: any[] = [];
      // The web client asks per class; do the same.
      for (const cid of cids) items.push(...(await cr.dueBetween([cid], from, to, a.limit ?? 50)).items);
      items.sort((x, y) => String(x.due).localeCompare(String(y.due)));
      return { items: await withCourseNames(items.slice(0, a.limit ?? 100)) };
    },
  );

  tool(
    "search_classwork",
    "Search classwork",
    "Search post titles and text across your classes (or one class) for a keyword.",
    {
      query: z.string(),
      course: s.course.optional(),
      per_class_limit: z.number().int().min(1).max(500).optional().describe("Max items scanned per topic (default 200)"),
    },
    READ,
    async (a) => {
      const q = a.query.toLowerCase();
      const cids = a.course ? [await courseId(a.course)] : (await cr.listCourses()).map((c) => c.id!);
      const hits: any[] = [];
      for (const cid of cids) {
        const getters = [
          async () => (await cr.allClasswork(cid, a.per_class_limit ?? 200)).flatMap((sec) => sec.items),
          async () => (await cr.stream(cid, 100)).items,
        ];
        for (const getter of getters) {
          for (const it of await getter())
            if (`${it.title ?? ""}\n${it.text ?? ""}`.toLowerCase().includes(q) && !hits.some((h) => h.id === it.id)) hits.push(it);
        }
      }
      return { items: await withCourseNames(hits) };
    },
  );

  tool(
    "get_item",
    "Get post / assignment",
    "Full details of a post, assignment, question or material: text, due date, points, attached files/links, your submission (status, your attachments, answer), and comments.",
    {
      course: s.courseOpt,
      item: s.item,
      include_comments: z.boolean().optional().describe("Include class + private comments (default true)"),
      raw: s.raw,
    },
    READ,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      const { items, raw } = await cr.lookupItems(cid, [iid]);
      const item: any = items[0];
      if (!item) throw new Error(`Item ${iid} not found in course ${cid}.`);
      const [withCreator] = await withCreators([item]);
      const out: any = { ...withCreator };
      out.materials = await cr.materials(cid, iid).catch((e) => `unavailable: ${e.message}`);
      if (item.kind === "assignment" || item.kind === "question") {
        const sub = await cr.submission(cid, iid).catch(() => undefined);
        out.mySubmission = sub?.submission;
        if (a.raw) out.rawSubmission = sub?.raw;
      }
      if (a.include_comments !== false) {
        out.classComments = await cr.classComments(cid, iid).catch((e) => `unavailable: ${e.message}`);
        if (item.kind === "assignment" || item.kind === "question")
          out.privateComments = await cr.privateComments(cid, iid).catch((e) => `unavailable: ${e.message}`);
      }
      if (a.raw) out.raw = raw[0];
      return out;
    },
  );

  tool(
    "get_my_submission",
    "Get my submission",
    "Your submission for an assignment or question: state (turned in, returned…), status (assigned/missing/done), attachments and answer.",
    { course: s.courseOpt, item: s.item, raw: s.raw },
    READ,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      const r = await cr.submission(cid, iid);
      if (!r.raw) throw new Error("No submission found (only assignments and questions assigned to you have one).");
      return a.raw ? { ...r.submission, raw: r.raw } : r.submission;
    },
  );

  tool(
    "get_my_work_in_course",
    "My work in a class",
    "All of your assigned work in one class with your submission status for each.",
    { course: s.course, limit: s.limit },
    READ,
    async (a) => {
      const cid = await courseId(a.course);
      const { items } = await cr.myWork(cid, a.limit ?? 100);
      const ids = items.filter((i) => i.kind === "assignment" || i.kind === "question").map((i) => i.id!);
      const subs = ids.length ? await cr.submissionsRaw(cid, ids) : [];
      const { submission } = await import("./parse.js");
      const byItem = new Map(subs.map((s) => [s?.[0]?.[1]?.[0], submission(s)]));
      return items.map((i) => ({ ...i, mySubmission: byItem.get(i.id) }));
    },
  );

  tool(
    "list_class_comments",
    "Read class comments",
    "Read the public class comments on a post or assignment.",
    { course: s.courseOpt, item: s.item },
    READ,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.classComments(cid, iid);
    },
  );

  tool(
    "list_private_comments",
    "Read private comments",
    "Read the private comments between you and your teacher on an assignment or question.",
    { course: s.courseOpt, item: s.item },
    READ,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.privateComments(cid, iid);
    },
  );

  // ======================================================================
  // Files (Drive)
  // ======================================================================

  tool(
    "get_file_info",
    "Get file info",
    "Metadata for a Drive file attached in Classroom (name, type, size, owner, link).",
    { file: s.file },
    READ,
    async (a) => cr.drive.metadata(driveId(a.file)),
  );

  tool(
    "download_file",
    "Download file",
    "Download a Classroom attachment (Drive file) to disk. Google Docs/Sheets/Slides are exported (default PDF for download; choose with export_format).",
    {
      file: s.file,
      save_to: z.string().optional().describe(`Directory or full file path (default ${downloadDir()})`),
      export_format: z
        .string()
        .optional()
        .describe("For Google Docs/Sheets/Slides: pdf, docx, xlsx, pptx, txt, csv, html, md, png, or a MIME type"),
    },
    { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    async (a) => {
      const id = driveId(a.file);
      const meta = await cr.drive.metadata(id);
      const native = meta.mimeType.startsWith("application/vnd.google-apps.");
      const exportMime = native ? toMime(a.export_format ?? "pdf") : undefined;
      const { bytes, mimeType } = await cr.drive.download(id, exportMime);
      let name = safeName(meta.name);
      if (native) name += "." + (EXPORT_EXT[mimeType] ?? "bin");
      let target = a.save_to ? path.resolve(a.save_to.replace(/^~(?=$|\/)/, os.homedir())) : downloadDir();
      if (!path.extname(target) || (fs.existsSync(target) && fs.statSync(target).isDirectory())) target = path.join(target, name);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, bytes);
      return { saved: target, name: meta.name, mimeType, bytes: bytes.length };
    },
  );

  tool(
    "read_file_content",
    "Read file content",
    "Read the contents of a Classroom attachment: Google Docs/Slides as text, Sheets as CSV, .docx/.pptx/.xlsx as extracted text, plain-text files as text, images as images, PDFs as an embedded PDF.",
    {
      file: s.file,
      max_chars: z.number().int().min(1000).optional().describe("Truncate text output (default 100000)"),
      export_format: z.string().optional().describe("Override export format for Google-native files (txt, csv, html, md, pdf…)"),
    },
    READ,
    async (a) => {
      const id = driveId(a.file);
      const exportMime = a.export_format ? toMime(a.export_format) : undefined;
      const { meta, bytes, mimeType } = await cr.drive.download(id, exportMime);
      const max = a.max_chars ?? 100_000;
      const header = `${meta.name} (${meta.mimeType}${mimeType !== meta.mimeType ? ` exported as ${mimeType}` : ""}, ${bytes.length} bytes)`;
      const clip = (t: string) => (t.length > max ? t.slice(0, max) + `\n…[truncated ${t.length - max} chars]` : t);
      const content: Content[] = [];
      const office = officeToText(bytes, `${mimeType} ${meta.name}`);
      if (office != null) content.push({ type: "text", text: `${header}\n\n${clip(office)}` });
      else if (/^text\/|json|xml|csv|javascript|x-python|x-sh|markdown/.test(mimeType))
        content.push({ type: "text", text: `${header}\n\n${clip(new TextDecoder().decode(bytes))}` });
      else if (/^image\/(png|jpeg|gif|webp)$/.test(mimeType) && bytes.length < 8_000_000)
        content.push({ type: "text", text: header }, { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType });
      else if (mimeType === "application/pdf" && bytes.length < 20_000_000)
        content.push(
          { type: "text", text: header },
          { type: "resource", resource: { uri: `https://drive.google.com/file/d/${id}`, mimeType, blob: Buffer.from(bytes).toString("base64") } },
        );
      else
        content.push({
          type: "text",
          text: `${header}\n\nThis file type can't be shown inline. Use download_file to save it to disk.`,
        });
      return { content };
    },
  );

  tool(
    "list_class_drive_folder",
    "List class Drive folder",
    "List the files in your Drive folder for a class (where Classroom stores your submitted work), or any Drive folder.",
    { course: s.course.optional(), folder: z.string().optional().describe("Drive folder id/link instead of a class") },
    READ,
    async (a) => {
      let folder = a.folder ? driveId(a.folder) : undefined;
      if (!folder) {
        if (!a.course) throw new Error("Pass a course or a folder.");
        folder = (await cr.courseMembership(await courseId(a.course))).driveFolderId;
        if (!folder) throw new Error("This class has no Drive folder for you yet.");
      }
      const files: any[] = [];
      let token: string | undefined;
      do {
        const r = await cr.drive.list(folder, token);
        files.push(...(r.files ?? []));
        token = r.nextPageToken;
      } while (token && files.length < 2000);
      return { folderId: folder, files };
    },
  );

  // ======================================================================
  // Writes: comments
  // ======================================================================

  tool(
    "post_class_comment",
    "Post class comment",
    "Post a public class comment on a post or assignment (visible to the whole class).",
    { course: s.courseOpt, item: s.item, text: z.string().min(1) },
    WRITE,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.postComment(cid, iid, "class", a.text);
    },
  );

  tool(
    "post_private_comment",
    "Post private comment",
    "Send a private comment to your teacher on an assignment or question.",
    { course: s.courseOpt, item: s.item, text: z.string().min(1) },
    WRITE,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.postComment(cid, iid, "private", a.text);
    },
  );

  tool(
    "edit_comment",
    "Edit comment",
    "Edit one of your own comments." + UNVERIFIED,
    {
      course: s.courseOpt,
      item: s.item,
      comment_id: z.string(),
      visibility: z.enum(["class", "private"]),
      text: z.string().min(1),
    },
    { ...WRITE, idempotentHint: true },
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.editComment(cid, iid, a.visibility, a.comment_id, a.text);
    },
  );

  tool(
    "delete_comment",
    "Delete comment",
    "Delete one of your own comments." + UNVERIFIED,
    { course: s.courseOpt, item: s.item, comment_id: z.string(), visibility: z.enum(["class", "private"]) },
    DESTRUCTIVE,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.deleteComment(cid, iid, a.visibility, a.comment_id);
    },
  );

  // ======================================================================
  // Writes: submissions
  // ======================================================================

  tool(
    "turn_in",
    "Turn in / mark as done",
    "Turn in your work for an assignment (or mark it as done if it has no attachments)." + UNVERIFIED,
    { course: s.courseOpt, item: s.item },
    { ...WRITE, idempotentHint: true },
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.turnIn(cid, iid);
    },
  );

  tool(
    "unsubmit",
    "Unsubmit",
    "Unsubmit (take back) work you turned in so you can change it. If it is past the due date it may be marked late when re-submitted." +
      UNVERIFIED,
    { course: s.courseOpt, item: s.item },
    { ...WRITE, idempotentHint: true },
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.unsubmit(cid, iid);
    },
  );

  tool(
    "answer_question",
    "Answer question",
    "Submit your answer to a question post (short answer or multiple choice). This also turns it in. Use get_item first to see the question type and choices." +
      UNVERIFIED,
    {
      course: s.courseOpt,
      item: s.item,
      answer: z.string().min(1).describe("Your answer text, or the exact text of the chosen option"),
      type: z.enum(["short_answer", "multiple_choice"]).optional().describe("Detected from the question when omitted"),
    },
    WRITE,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      let kind = a.type;
      if (!kind) {
        const it: any = (await cr.lookupItems(cid, [iid])).items[0];
        if (it?.kind !== "question") throw new Error("This item is not a question post.");
        kind = it.question?.type === "MULTIPLE_CHOICE" ? "multiple_choice" : "short_answer";
      }
      return cr.answerQuestion(cid, iid, a.answer, kind);
    },
  );

  tool(
    "add_link_attachment",
    "Attach link",
    "Attach a link (URL) to your work on an assignment. Does not turn it in." + UNVERIFIED,
    { course: s.courseOpt, item: s.item, url: z.string().min(1) },
    WRITE,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.addAttachments(cid, iid, [linkMaterial(a.url)]);
    },
  );

  tool(
    "add_drive_file_attachment",
    "Attach Drive file",
    "Attach an existing Google Drive file to your work on an assignment. Does not turn it in." + UNVERIFIED,
    { course: s.courseOpt, item: s.item, file: s.file },
    WRITE,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      const meta = await cr.drive.metadata(driveId(a.file));
      return cr.addAttachments(cid, iid, [driveMaterial(meta.id, meta.name, meta.mimeType, meta.webViewLink)]);
    },
  );

  tool(
    "upload_to_drive",
    "Upload file to Drive",
    "Upload a local file to your Google Drive (optionally into a folder, e.g. your class folder). Returns the Drive file id." +
      UNVERIFIED,
    {
      path: z.string().describe("Local file path"),
      name: z.string().optional().describe("File name in Drive (default: local name)"),
      folder: z.string().optional().describe("Drive folder id/link"),
      course: z.string().optional().describe("Put it in your Drive folder for this class instead of `folder`"),
    },
    WRITE,
    async (a) => {
      const up = await uploadLocal(a.path, a.name, a.folder, a.course);
      return up;
    },
  );

  tool(
    "upload_and_attach_file",
    "Upload and attach file",
    "Upload a local file into your class Drive folder and attach it to your work on an assignment. Does not turn it in." + UNVERIFIED,
    { course: s.courseOpt, item: s.item, path: z.string().describe("Local file path"), name: z.string().optional() },
    WRITE,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      const up = await uploadLocal(a.path, a.name, undefined, cid);
      const r = await cr.addAttachments(cid, iid, [driveMaterial(up.id, up.name, up.mimeType, up.webViewLink)]);
      return { uploaded: up, ...r };
    },
  );

  tool(
    "remove_attachment",
    "Remove attachment",
    "Remove one of your own attachments from your work on an assignment (match by material id, Drive file id, URL or title). Only possible while not turned in." +
      UNVERIFIED,
    { course: s.courseOpt, item: s.item, attachment: z.string().describe("materialId, driveFileId, url or exact title") },
    DESTRUCTIVE,
    async (a) => {
      const { cid, iid } = await itemCtx(a);
      return cr.removeAttachment(cid, iid, a.attachment.trim());
    },
  );

  // ======================================================================
  // Writes: enrollment
  // ======================================================================

  tool(
    "join_class",
    "Join class with code",
    "Join a class using its class code." + UNVERIFIED,
    { code: z.string().min(5).max(8).describe("Class code, e.g. abc1def") },
    WRITE,
    async (a) => ({ ok: true, response: await cr.joinWithCode(a.code) }),
  );

  tool(
    "accept_invitation",
    "Accept class invitation",
    "Accept an invitation to join a class (the course id is shown on the invitation / in list_courses)." + UNVERIFIED,
    { course: s.course },
    WRITE,
    async (a) => ({ ok: true, response: await cr.acceptInvite(resolveId(a.course, "course")) }),
  );

  tool(
    "leave_class",
    "Leave (unenroll from) class",
    "Unenroll yourself from a class. You will lose access to it until re-invited or you re-join with a code." + UNVERIFIED,
    { course: s.course, confirm: z.literal(true).describe("Must be true") },
    DESTRUCTIVE,
    async (a) => ({ ok: true, response: await cr.leaveCourse(await courseId(a.course)) }),
  );

  // ======================================================================
  // Escape hatch
  // ======================================================================

  tool(
    "raw_rpc",
    "Raw Classroom RPC",
    "Advanced: call any Classroom web-client batchexecute RPC by id with a JSON payload and return the decoded response. Can perform writes; use only if you know the RPC.",
    {
      rpc_id: z.string().describe("e.g. pONvgf"),
      payload: z.string().describe("JSON payload (inner request array)"),
    },
    { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    async (a) => cr.rpc.rpc(a.rpc_id, JSON.parse(a.payload)),
  );

  // ----------------------------------------------------------------------

  async function withCreators<T extends { creatorId?: string }>(items: T[]) {
    const users = await cr.getUsers(items.map((i) => i.creatorId!).filter(Boolean)).catch(() => []);
    const byId = new Map(users.map((u: any) => [u.id, u.name]));
    return items.map((i) => ({ ...i, creator: i.creatorId ? byId.get(i.creatorId) : undefined }));
  }

  async function withCourseNames<T extends { courseId?: string }>(items: T[]) {
    const courses = await cr.listCourses({ includeArchived: true }).catch(() => []);
    const byId = new Map(courses.map((c) => [c.id, c.name]));
    return items.map((i) => ({ ...i, courseName: i.courseId ? byId.get(i.courseId) : undefined }));
  }

  async function uploadLocal(p: string, name?: string, folder?: string, course?: string) {
    const abs = path.resolve(p.replace(/^~(?=$|\/)/, os.homedir()));
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`No such file: ${abs}`);
    const data = new Uint8Array(fs.readFileSync(abs));
    const ext = path.extname(abs).slice(1).toLowerCase();
    const mime = MIME_BY_EXT[ext] ?? "application/octet-stream";
    let parent = folder ? driveId(folder) : undefined;
    if (!parent && course) parent = (await cr.courseMembership(await courseId(course)).catch(() => undefined))?.driveFolderId;
    return cr.drive.upload(name ?? path.basename(abs), mime, data, parent);
  }
}

function toMime(fmt: string): string {
  if (fmt.includes("/")) return fmt;
  const f = fmt.toLowerCase().replace(/^\./, "");
  if (f === "md" || f === "markdown") return "text/markdown";
  if (f === "txt" || f === "text") return "text/plain";
  return (
    Object.entries(EXPORT_EXT).find(([, ext]) => ext === f)?.[0] ??
    (() => {
      throw new Error(`Unknown export format "${fmt}"`);
    })()
  );
}
