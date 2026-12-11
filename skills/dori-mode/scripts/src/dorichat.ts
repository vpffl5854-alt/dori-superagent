/**
 * 도리방: the owner's own Telegram chat with Dori (a bot of its own, apart from the cat bot). A backlog item waiting
 * for the owner's yes comes with buttons; a press is one of three answers, and only the owner's presses count.
 * Text the owner types goes to the lead's inbox, so the chat is also a way to give the lead work.
 */

export type Action = "go" | "hold" | "drop";
export type Press = { readonly action: Action; readonly id: string };

const LABELS: Readonly<Record<Action, string>> = { go: "진행", hold: "보류", drop: "버리기" };
/** Telegram's limit for callback_data is 64 bytes; a backlog id longer than this cannot be a button. */
const DATA_MAX = 64;
const ID = /^[A-Za-z0-9._-]+$/;

export const callbackData = (action: Action, id: string): string => `bl:${action}:${id}`;

export const parsePress = (data: string | undefined): Press | undefined => {
  const m = /^bl:(go|hold|drop):(.+)$/.exec(data ?? "");
  return m?.[1] && m[2] && ID.test(m[2]) ? { action: m[1] as Action, id: m[2] } : undefined;
};

export type Approval = { readonly id: string; readonly label: string };

/** One row per item: its label on a button that does nothing, then 진행 · 보류 · 버리기. */
export const approvalKeyboard = (
  items: readonly Approval[],
): { inline_keyboard: { text: string; callback_data: string }[][] } => ({
  inline_keyboard: items
    .filter((i) => ID.test(i.id) && callbackData("hold", i.id).length <= DATA_MAX)
    .map((i) =>
      (["go", "hold", "drop"] as const).map((a) => ({
        text: `${LABELS[a]} ${i.label}`,
        callback_data: callbackData(a, i.id),
      })),
    ),
});

/** What the lead hears for a press. A yes is started by the hourly loop, so the lead is told it happened and asked only
 * for the finish report (a second start by the lead would race the loop's lane); 버리기 and 보류 tell nobody. */
export const leadText = (p: Press): string | undefined =>
  p.action === "go"
    ? `[도리방] 지브가 approve 했어: backlog ${p.id}. 레인 시작은 루프가 해 — 직접 start 하지 말고, 끝나면 도리방에 한 줄로 알려줘.`
    : undefined;

/** The short answer shown on the owner's phone right after the press. A yes is the loop's start, not the lead's. */
export const pressAnswer = (p: Press, ok: boolean): string =>
  !ok
    ? `${p.id}: 처리 못 했어요. 다시 눌러 주세요`
    : `${p.id}: ${LABELS[p.action]}${p.action === "go" ? " — 루프가 레인으로 시작해요" : ""}`;

/**
 * The lead's inbox line for text the owner typed in 도리방, with how to answer there. It goes to the harness over its
 * argv, never back through `Telegram`, so it is not in the sent log; the confirmation the owner sees is a fixed line.
 */
export const forwardText = (text: string, replyArgv: readonly string[]): string =>
  [`[도리방] 지브: ${text}`, `답은 도리방으로 보내: ${replyArgv.join(" ")} "<답>"`].join("\n");
