#!/usr/bin/env node
/**
 * Google Classroom MCP server (student perspective), authenticated with your
 * Google browser session cookies instead of OAuth.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { Classroom } from "./classroom.js";
import { loadCookies } from "./cookies.js";
import { createClassroom } from "./setup.js";
import { registerTools } from "./tools.js";

async function main() {
  const server = new McpServer(
    { name: "google-classroom", version: "0.1.0" },
    {
      instructions:
        "Student-side Google Classroom access using the user's own signed-in session. " +
        "Start with list_courses or list_todo. Course and item arguments accept numeric ids, classroom.google.com links, " +
        "or (for courses) part of the class name. Write tools act on the user's real account: confirm with the user before " +
        "turning in, unsubmitting, posting comments, or leaving a class.",
    },
  );
  let classroom: Classroom;
  try {
    classroom = createClassroom(loadCookies());
  } catch (e: any) {
    // Still start, so the client can show the configuration error on first use.
    const msg = e?.message ?? String(e);
    console.error(`[google-classroom-mcp] ${msg}`);
    classroom = new Proxy({} as Classroom, {
      get() {
        throw new Error(msg);
      },
    });
  }
  registerTools(server, classroom);
  await server.connect(new StdioServerTransport());
  console.error("[google-classroom-mcp] ready on stdio");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
