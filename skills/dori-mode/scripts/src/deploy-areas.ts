/**
 * Which live scenarios a change must pass: a commit that touches one service is proven by that service's scenario,
 * not by an unrelated one that happened to pass. Paths are repository-relative, as `git diff --name-only` prints them.
 */
const AREAS: readonly { readonly scenario: string; readonly paths: RegExp }[] = [
  { scenario: "디코도리", paths: /messenger\/discord|cli-messenger\.ts$/ },
  { scenario: "도리톡", paths: /messenger\/doritalk|doritalk/ },
  { scenario: "도리 손", paths: /browser-bridge|cli-browser/ },
  // The deploy does not rebuild the Safari extension (safari-ext/build.sh is by hand), so the running hand would be the
  // old one: such a change needs the owner's check like the Discord path.
  { scenario: "사파리 확장", paths: /safari-ext\// },
  { scenario: "맥손 머리", paths: /\/mac[-.]|cli-mac\.ts$|mac-web|mac-login/ },
];

export const requiredScenarios = (files: readonly string[]): Set<string> =>
  new Set(AREAS.filter((a) => files.some((f) => a.paths.test(f))).map((a) => a.scenario));
