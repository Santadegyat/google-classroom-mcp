/**
 * Minimal text extraction for Office Open XML files (docx/pptx/xlsx), which are
 * the most common attachments in Classroom and cannot be exported by Drive.
 */
import zlib from "node:zlib";

function unzip(buf: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  // Locate End Of Central Directory record.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    const lNameLen = buf.readUInt16LE(local + 26);
    const lExtraLen = buf.readUInt16LE(local + 28);
    const start = local + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(start, start + csize);
    try {
      files.set(name, method === 0 ? Buffer.from(data) : method === 8 ? zlib.inflateRawSync(data) : Buffer.alloc(0));
    } catch {
      /* skip unreadable entry */
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, "&");

function paragraphs(xml: string, para: string, run: string): string {
  const out: string[] = [];
  const pre = new RegExp(`<${para}[ >][\\s\\S]*?</${para}>`, "g");
  const tre = new RegExp(`<${run}(?: [^>]*)?>([\\s\\S]*?)</${run}>`, "g");
  for (const p of xml.match(pre) ?? []) {
    let line = "";
    const withTabs = p.replace(/<w:tab\/>/g, "<w:t>\t</w:t>").replace(/<w:br\/>/g, "<w:t>\n</w:t>");
    for (const m of withTabs.matchAll(tre)) line += m[1];
    out.push(decode(line));
  }
  return out.join("\n");
}

const natural = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

export function officeToText(bytes: Uint8Array, mimeOrName: string): string | undefined {
  const kind = /wordprocessingml|\.docx$/i.test(mimeOrName)
    ? "docx"
    : /presentationml|\.pptx$/i.test(mimeOrName)
      ? "pptx"
      : /spreadsheetml|\.xlsx$/i.test(mimeOrName)
        ? "xlsx"
        : undefined;
  if (!kind) return undefined;
  const files = unzip(Buffer.from(bytes));
  const get = (n: string) => files.get(n)?.toString("utf8") ?? "";
  if (kind === "docx") return paragraphs(get("word/document.xml"), "w:p", "w:t");
  if (kind === "pptx") {
    const slides = [...files.keys()].filter((k) => /^ppt\/slides\/slide\d+\.xml$/.test(k)).sort(natural);
    return slides.map((s, i) => `--- Slide ${i + 1} ---\n${paragraphs(get(s), "a:p", "a:t")}`).join("\n\n");
  }
  // xlsx: shared strings + per-sheet cell values (no formulas/format).
  const shared = (get("xl/sharedStrings.xml").match(/<si>[\s\S]*?<\/si>/g) ?? []).map((si) =>
    decode([...si.matchAll(/<t(?: [^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join("")),
  );
  const sheets = [...files.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort(natural);
  return sheets
    .map((s, i) => {
      const rows = (get(s).match(/<row[ >][\s\S]*?<\/row>/g) ?? []).map((row) =>
        [...row.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)]
          .map((c) => {
            const t = c[1].match(/t="(\w+)"/)?.[1];
            const v = c[2]?.match(/<v>([\s\S]*?)<\/v>/)?.[1];
            const is = c[2]?.match(/<t(?: [^>]*)?>([\s\S]*?)<\/t>/)?.[1];
            if (t === "s" && v != null) return shared[Number(v)] ?? "";
            if (t === "inlineStr") return decode(is ?? "");
            return decode(v ?? "");
          })
          .join("\t"),
      );
      return `--- Sheet ${i + 1} ---\n${rows.join("\n")}`;
    })
    .join("\n\n");
}
