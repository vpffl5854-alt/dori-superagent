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
  // The held press carries the ref of the reading the owner approved (mac-web.ts WebPress.code.ref): that box is the
  // one to fill, and it is looked up by that ref alone. A filled approved box is never typed over.
  const held = w.code?.ref;
  if (!held) return { ok: false, note: "인증번호 칸 승인 정보가 없어요" };
  const at = page.items.find((i) => i.ref === held);
  if (!at || at.label !== w.label || at.kind !== w.kind)
    return { ok: false, note: `"${w.label}" 칸을 다시 찾지 못했어요 (페이지가 다시 그려졌어요)` };
  const approved = at;
  if (approved.filled === true) return { ok: false, note: allFilledText() };
  if (codeField({ items: [approved] }).ref !== approved.ref)
    return { ok: false, note: `"${w.label}" 칸이 더 이상 인증번호 칸이 아니에요` };
  // Never type over text, and never type blind: only a box read again as the same label and kind, and empty, is typed.
  const stillEmpty = async (tabId: number) => {
    const read = await readPage(b, tabId);
    if (!read) return false;
    let box;
    for (const i of read.items) if (i.ref === approved.ref) box = i;
    return box && box.filled === true ? false : true;
  };
  const r = await fillCode(w.tabId, approved.ref, approved.label, { ...d, browser: b, stillEmpty });
  return { ok: r.ok, note: r.result };
};
