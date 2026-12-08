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
  // Two boxes can share one name, so the approved one is fixed by its place in the reading the owner approved; the
  // first box of that label and kind stands in when the page no longer shows it. A filled approved box is not typed over.
  const approved =
    page.items.find((i) => i.label === w.label && i.kind === w.kind && !i.filled) ??
    page.items.find((i) => i.label === w.label && i.kind === w.kind);
  if (!approved) return { ok: false, note: `"${w.label}" 칸이 페이지에 없어서 안 넣었어요` };
  if (approved.filled === true) return { ok: false, note: allFilledText() };
  if (codeField({ items: [approved] }).ref !== approved.ref)
    return { ok: false, note: `"${w.label}" 칸이 더 이상 인증번호 칸이 아니에요` };
  const stillEmpty = async (tabId: number, ref: string) => {
    const now = await readPage(b, tabId);
    const box =
      now?.items.find((i) => i.ref === ref) ?? now?.items.find((i) => i.label === w.label && i.kind === w.kind);
    return box ? box.filled !== true : undefined;
  };
  const r = await fillCode(w.tabId, approved.ref, approved.label, { ...d, browser: b, stillEmpty });
  return { ok: r.ok, note: r.result };
};
