/**
 * Every test run sends Telegram messages through `Telegram`, and each of those now appends to `$DORI_HOME/logs/
 * dorichat-sent.log`. Untouched, a suite would write its synthetic chats and tokens into the owner's real record.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env["DORI_SENT_LOG"] ??= join(mkdtempSync(join(tmpdir(), "dori-sent-log-")), "dorichat-sent.log");
