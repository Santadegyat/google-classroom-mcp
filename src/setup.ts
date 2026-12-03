import { Classroom } from "./classroom.js";
import { ClassroomClient } from "./client.js";
import { CookieJar } from "./cookies.js";
import { DriveClient } from "./drive.js";
import { nodeTransport, sapisidHash } from "./http.js";

export function createClassroom(jar: CookieJar, authuser = Number(process.env.GCLASSROOM_AUTHUSER ?? 0)) {
  const transport = nodeTransport(jar);
  const rpc = new ClassroomClient(transport, authuser, process.env.GCLASSROOM_USER_ID ? { userId: process.env.GCLASSROOM_USER_ID } : {});
  const drive = new DriveClient(
    transport,
    () => sapisidHash(jar),
    async () => (await rpc.getSession()).apiKey,
    authuser,
  );
  return new Classroom(rpc, drive);
}
