/** dori sms latest [--since T] [--from S] [--wait]: 도리톡 대문에 온 인증문자 중 가장 최근 것(맥손의 인증번호 칸). */
import { type Command, die } from "./cli-context.ts";
import { parseSince, smsFetchOf, smsLine, waitSms } from "./sms.ts";

const sms: Command = async ({ positionals, opt, values }) => {
  if ((positionals[0] ?? "latest") !== "latest") die("dori sms latest [--since T] [--from S] [--wait] [--wait-min N]");
  const since = parseSince(opt("since"));
  const from = opt("from");
  const waitMs = values["wait"] === true ? Number(opt("wait-min") ?? 1) * 60_000 : 0;
  let hit: Awaited<ReturnType<typeof waitSms>> = null;
  try {
    hit = await waitSms(smsFetchOf(), { since, ...(from ? { from } : {}) }, { waitMs });
  } catch (e) {
    die(e instanceof Error ? e.message : String(e));
  }
  if (!hit) {
    console.log("SMS_NONE");
    process.exitCode = 1;
    return;
  }
  console.log(JSON.stringify(hit));
  console.error(smsLine(hit));
};

export const smsCommands: Readonly<Record<string, Command>> = { sms };
