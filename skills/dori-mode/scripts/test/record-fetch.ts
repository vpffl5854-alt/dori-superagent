import { appendFileSync } from "node:fs";

// Preloaded into a CLI process by the messenger and memory CLI tests (and upstream's send-cli/slack-owner-wiring):
// every request is appended to $DORI_TEST_FETCH_LOG and answered with a successful reply for its API, so no request
// leaves the machine. DORI_TEST_NO_RECEIPT answers with no receipt, the way a chat that proves nothing does.
const log = process.env["DORI_TEST_FETCH_LOG"] ?? "";
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  appendFileSync(
    log,
    `${JSON.stringify({ url, body: typeof init?.body === "string" ? JSON.parse(init.body) : null })}\n`,
  );
  if (url.includes("slack.com/api/")) {
    if (process.env["DORI_TEST_NO_RECEIPT"])
      return new Response(JSON.stringify({ ok: true, result: {} }), { status: 200 });
    const method = url.split("/").pop() ?? "";
    const body =
      method === "auth.test"
        ? { ok: true, user_id: "U_BOT" }
        : method === "chat.postMessage"
          ? { ok: true, ts: "123.456" }
          : { ok: true, threads: [], messages: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  }
  const body = process.env["DORI_TEST_NO_RECEIPT"]
    ? { ok: true, result: {} }
    : { ok: true, id: "1234567", channel: "C1", ts: "123.456", result: { message_id: 99 } };
  return new Response(JSON.stringify(body), { status: 200 });
}) as typeof fetch;
