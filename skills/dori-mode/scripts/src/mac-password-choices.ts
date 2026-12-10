/** Which 🔐 buttons a SecurityAgent sheet gets, read from its accessibility snapshot (mac-password.ts). */

/** One 🔐 button: its words, and the sheet button pressed after the password (none: Return, the sheet's OK). */
export type Choice = { readonly label: string; readonly press?: string };
/** Our own secrets in the keychain (vault.ts `dori-<name>`, doritalk's `doritalk-owner-key`). */
const OURS = /^(?:dori|doritalk)-[A-Za-z0-9._-]+$/;
/**
 * What the 🔐 buttons press on a SecurityAgent sheet (지브 2026-12-08): a keychain access sheet (it has 항상 허용) for
 * one of our secrets takes the password and 항상 허용, so the same reader is not asked again; one for anything else
 * leaves the choice to the owner; every other sheet (install, admin, the keychain's own password) takes the password
 * and OK only, and asks again next time.
 */
export const passwordChoices = (snapshot: string): { choices: Choice[]; note?: string } => {
  const buttons = [...snapshot.matchAll(/- button "([^"\n]+)" \[ref=e\d+\]/g)].map((m) => m[1] ?? "");
  const always = buttons.find((b) => /^(?:항상 허용|always allow)$/i.test(b));
  if (!always) return { choices: [{ label: "🔐 암호 넣고 확인" }] };
  const words = [...snapshot.matchAll(/statictext [^\n]*?: "([^"\n]*)"/g)].map((m) => m[1] ?? "").join("\n");
  const names = [...words.matchAll(/[‘“']([^’”'\n]+)[’”']/g)].map((m) => m[1] ?? "");
  // The grant is about the item the sheet names as the secret it wants ("... ‘<item>’ 키의 기밀 정보를 ..."), so only that
  // name may decide it. A lookalike quoted somewhere else (a proposed name, a path in the sentence) must not turn a sheet
  // into one silent "always allow" button: with one button out, nothing on screen names the item (2026-12-10 review).
  const item = [...words.matchAll(/[‘“']([^’”'\n]+)[’”']\s*키의/g)].map((m) => m[1] ?? "");
  if (item.length > 0 && item.every((n) => OURS.test(n!)) && names.length > 0)
    return { choices: [{ label: "🔐 암호 넣고 항상 허용", press: always }] };
  const once = buttons.find((b) => /^(?:허용|allow)$/i.test(b));
  return {
    choices: [
      ...(once ? [{ label: "🔐 암호 넣고 이번만 허용", press: once }] : []),
      { label: "🔐 암호 넣고 항상 허용", press: always },
    ],
    note: "우리 비밀값이 아닌 키체인 항목이라 '항상 허용'은 맥손이 정하지 않아요. 골라 주세요(안 누르면 거부돼요).",
  };
};
/** The sheet's first line of text: the helper finds that very window by it (`--window-text`), not just any sheet. */
export const sheetMark = (snapshot: string): string => /statictext [^\n]*?: "([^"\n]+)"/.exec(snapshot)?.[1] ?? "";
/** What the sheet asks (who wants what), so the owner knows what the password unlocks. */
export const sheetAsks = (snapshot: string): string =>
  [...snapshot.matchAll(/statictext \[ref=e\d+\]: "([^"]*)"/g)]
    .map((m) => m[1])
    .slice(0, 2)
    .join(" ");
