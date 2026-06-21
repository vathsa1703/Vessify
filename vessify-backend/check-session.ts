import { auth } from "./src/auth.js";

async function checkSession() {
  const headers = new Headers();
  headers.set("cookie", "better-auth.session_token=GgFteNZYL83g6nTaAROzRlbr2AbMfZjd");

  const session = await auth.api.getSession({ headers });
  console.log("auth.api.getSession() returns:");
  console.log(JSON.stringify(session, null, 2));
}

checkSession().catch(console.error);
