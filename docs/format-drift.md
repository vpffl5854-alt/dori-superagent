# 포맷 드리프트: 편집 뒤 자동 포맷이 들여쓰기를 탭으로 되돌린다 (2026-12-13)

이 문서는 원인 조사 결과다. 코드는 넣지 않았다 — 리드 지시("결론은 코드 수정이 아니라 원인 + 고칠 곳 + 패치안")에 맞춰, 레포에는 근거와 재현 절차만 남긴다.

## 확정 규칙: biome 은 파일 위치가 아니라 **실행 cwd** 에서 설정을 찾는다
리드 실측 표(확정치):

| cwd | 파일 | 결과 |
|---|---|---|
| `/tmp` | `<repo>/ZZa.ts` | 탭 (기본값) |
| `<repo>` | `<repo>/ZZb.ts` | 공백 2칸 |
| `<worktree>` | `<worktree>/ZZc.ts` | 공백 2칸 |
| `~/.dori-superagent` | 워크트리 파일 | rc=1 `nested root configuration` |

이 판도 같은 결론이다: 설정 있는 디렉터리는 탭→공백, 설정 없는 디렉터리는 탭 유지이면서 공백 2칸 파일을 탭으로 바꾼다(biome 2.6.8). 파일이 cwd(=설정) 밖이면 `path is expected to be under the root` 또는 `nested root configuration` 으로 rc≠0.

## 정정
- 앞서 "biome 이 PATH 에 없어 포맷이 조용히 끝난다 / 포맷 0회" 는 틀렸다. `w1()` 은 `h0(["biome"], root)` 로 바이너리를 해석하므로 PATH 에 없어도 `node_modules/.bin/biome` 을 찾아 실행한다. 레인 세션 로그(아래 경로의 `.jsonl`)에 `(OmO) auto-formatted src/live-repo.ts with biome (+41/-41 lines)` 같은 성공 기록이 남아 있다. 세션 폴더는 `~/.omo/agent/sessions/` 아래 `worktrees-<lane>--/` 형식이다.
- 같은 시각대에 `vault-launchd-keychain-timeout` 레인도 `auto-formatted src/vault.ts` 를 여러 번 남기고 탭 544줄을 `3fae586` 으로 수동 복구했다.

## 확정한 것 (omo.js 원문)
1. **포매터 주체**: 플러그인 `~/.omo/binary-runtime/5.1.107/plugin/extensions/omo.js` 의 `lsp` 확장 `f2()` → `w1()`. dori 레포 코드가 아니다.
2. **spawn cwd**: hook 은 둘이고 둘 다 `register(n, r)` 의 `n` 에서 세션 cwd 를 잡는다.
   ```
   let i = n.cwd ?? process.cwd(), o = e.postEdit?.runDiagnostics ?? m2(i, ...), a = pO(() => e.formatter ?? ...)
   postEdit 포매터:  a.get()(s, n.cwd ?? process.cwd(), v2(i))       // w1 의 cwd 가 그대로 이 값
   진단 훅:          runDiagnostics: m2(process.cwd()), pX(..., {cwd: i})
   ```
   `w1(file, recipe, cwd, ...)` 는 `spawn(bin, ["format","--write",absFile], {cwd})` 로 이 값을 넘기고, 설정 탐색은 `ov({cwd: i})` 이므로 같은 cwd 를 본다.
3. **레시피에 플래그 없음**: `g1()` 은 `{command:"biome", args:["format","--write"]}`. 들여쓰기 기본값(`insertSpaces:false, tabSize:4`)은 LSP 경로(`lsp-daemon/dist/cli.js`)에만 있다.
4. **실패 시 원복**: `w1()` 은 종료코드 0 이외면 `PX(e, l)` 로 원문 복원 후 `{status:"unchanged"}` 를 돌려준다. 그래서 biome rc≠0 은 탭을 남기지 않는다.
5. **설정 노브 없음**: `formatOnMutation` 은 `~/.omo/omo.jsonc` 에 없어 기본 `{mode:"best-effort", maxFileBytes:1048576, timeoutMs:3000}`. 스키마가 `strict` 라 `config:` 키나 환경변수로 cwd·플래그를 바꿀 수 없다.
6. **`spawn` 은 env 를 넘기지 않는다**: `{cwd: n, stdio: "ignore", shell, windowsHide}` 만 넘겨 부모 환경을 상속한다. LSP 폴백 전에는 파일 기준 프로젝트 루트를 cwd 로 넘기므로 cwd 와 파일 루트가 갈릴 수 있다.

## 세션 기록 전수 대조 (2026-12-12~13)
- `fixer-brief-live-path`: eval 셀 237개 중 26개(`auto-formatted` 포함), edit/write tool 편집은 formatting 0회.
- `fix-self-20261213`: eval 20 / 237. `vault-launchd-keychain-timeout`: 108 / 651. `telegram-edit-kind-gate-mutation`: 66 / 237.
- **edit/write tool 편집에서는 포매터가 한 번도 안 났다**(두 레인 모두 0). 포매터는 **eval 셀 안에서 썼고 셀의 write hooks 로 넘어간 파일**에만 붙는다: `Workspace files written during this cell (1), sent through the write hooks: - src/live-repo.ts / [write hooks] src/live-repo.ts / (OmO) auto-formatted ...`. 이 판이 방금 만든 파일에서도 같은 방식으로 붙었다.
- 오염된 레인들의 세션 cwd(`worktrees/<lane>`)와 이 판의 cwd 가 같고, 그 워크트리에서 `biome format --write` 하면 설정이 잡힌다. 즉 오염은 "워크트리에서 포매터가 설정을 못 봤다" 가 아니다.
- 오염된 실물 `worktrees/fixer-brief-live-path/src/live-repo.ts` 는 지금도 탭 41줄(80줄 중)을 들고 있다. 그 HEAD 판에 들여쓰기만 탭으로 맞춘 표본은 git 저장소·`biome.jsonc` 아래에서 `format --write` 하면 탭→공백(로그의 `+41/-41` 과 같은 모양)이고, 설정 없는 디렉터리의 `check` 는 탭을 잡지 않는다.
- 남은 변수: 그 셀들이 어떤 CLI 로 어떤 cwd 에서 썼는지(레인 원문 로그의 셀 코드)이며, 그것까지는 이 판에서 닫지 못했다(fleet transport 미연결로 새 판 실험 불가).

## 고칠 곳 판정
- **omo.js (바이너리, 지브 승인 필요, 수정 금지)**:
  1. `g1()` 의 biome `args` 에 들여쓰기 플래그를 붙인다: `["format","--write","--indent-style=space","--indent-width=2"]` (5.1.106·5.1.107 두 곳, 5.1.106 은 업데이터가 덮어쓴다).
  2. `w1()` 의 `{status:"missing"}`·`"unchanged"` 를 상태 줄에 한 줄로 남긴다(`format: missing biome`).
  3. 파일이 spawn cwd(=설정 루트) 밖이면 포맷을 건너뛰거나 `--config-path` 로 파일 쪽 설정을 지정한다.
   → **후속 처리**: 들여쓰기 플래그 대신 cwd 를 파일의 레포 루트로 옮기는 패치안을 `scripts/patches/omo-format-cwd.mjs` 에 넣었다. 탭·width4 레포를 보존하고, 레포 밖 파일은 설정 없는 임시 루트로 격리한다(본체 omo.js 는 손대지 않음).
- **dori 레포**: 코드로 고칠 것이 없어 이 문서만 남긴다. 탭이 들어간 커밋을 막는 게이트가 필요해지면 별도 PR 로 요청한다.

## 재현 절차 (한 블록 = 한 bash 호출, 2026-12-13 두 레인에서 통과)
```bash
cd <worktree> && <repo>/node_modules/.bin/biome format --write <files> \
  && <repo>/node_modules/.bin/biome check . && git add -A && git commit -qm "..." && git push
```
탭 검사는 `sed -n l file | grep '^\\t'` 로 한다(`grep -P` 는 macOS 에 없다).
