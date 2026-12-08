/** After 진행: a held verification-code fill (mac-web.ts op code), typed only on the page and field the owner approved. */
import { allFilledText, type CodeDeps, codeField, fillCode } from "./mac-login.ts";
import { type Browser, readPage, samePage, type WebPress } from "./mac-web.ts";

export const codeAgain = async (
  b: Browser,
  w: WebPress,
  d: Omit<CodeDeps, "browser"> & { readonly from: string },
): Promise<{ ok: boolean; note: string }> => {
  const page = await readPage(b, w.tabId);
  if (!page) return { ok: false, note: "그 사파리 탭을 못 읽었어요 (닫혔거나 도리 손이 꺼졌어요)" };
  if (!samePage(page.url, w.url)) return { ok: false, note: `페이지가 바뀌어서 인증번호를 안 넣었어요 (${page.url})` };
  // The approved field itself, not "some code field is filled": another box being full must not stop this one, and a
  // full box of the approved name must (2026-12-08 review).
  const approved = page.items.find((i) => i.label === w.label && i.kind.startsWith("input"));
  if (!approved) return { ok: false, note: `"${w.label}" 칸이 페이지에 없어서 안 넣었어요` };
  if (approved.filled === true) return { ok: false, note: allFilledText() };
  const field = codeField(page);
  if (field.ref !== approved.ref) return { ok: false, note: `"${w.label}" 칸이 더 이상 인증번호 칸이 아니에요` };
  const item = approved;
  // The wait for the SMS can run a minute: the field is read again at the moment of typing, not only here.
  const stillEmpty = async (tabId: number, ref: string) => {
    const now = await readPage(b, tabId);
    const box = now?.items.find((i) => i.ref === ref || (i.label === w.label && i.kind.startsWith("input")));
    return box ? box.filled !== true : undefined;
  };
  const r = await fillCode(w.tabId, item.ref, item.label, { ...d, browser: b, stillEmpty });
  return { ok: r.ok, note: r.result };
};
