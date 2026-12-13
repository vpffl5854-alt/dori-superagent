# 포맷 드리프트: 편집 뒤 자동 포맷이 들여쓰기를 탭으로 되돌린다 (2026-12-13)

## 한 줄 결론
- autoformat 본체는 omo 의 `lsp` 포스트에디트 포매터다. 실행 경로는 플러그인 `~/.omo/binary-runtime/<ver>/plugin/extensions/omo.js` 의 `f2()`(`name:"lsp"`) → `w1()`(스폰)이다. dori 레포 코드가 아니다.
- `w1()` 은 `cwd:<워크스페이스 루트>` 로 `biome format --write <파일>` 를 스폰한다. biome 은 설정을 **파일 위치가 아니라 cwd** 에서 위로 올라가며 찾는다.
- 워크트리에는 `node_modules` 가 없어서 `spawn biome` 이 `ENOENT` → `{status:"missing"}` 으로 **조용히** 끝난다. 이 판에서 TS 파일을 쓰고 고쳐도 포맷이 한 번도 돌지 않은 이유다.
- 그래서 이 판에서 실패의 마지막 한 다리는 아직 확인 못 했다(§4). 실패한 레인들은 `node_modules/.bin` 을 PATH 에 넣었으므로 그때만 biome 이 실제로 돌았다. 그 조건의 실측이 서로 다르다: `fix-self-20261213` 에는 탭 54개가 남았고, 이 판에서 같은 지연 창을 `bun` 으로 관찰하니 탭이 그대로였다.
- omo 포매터 레시피(`g1()`)는 **플래그를 붙이지 않는다**: `{command:"biome", args:["format","--write"]}`. 들여쓰기 기본값(`insertSpaces:false, tabSize:4`)은 LSP 경로(`lsp-daemon/dist/cli.js`)에만 있다. 바이너리는 고치지 않는다(리드 요구).
- 드리프트가 남기는 피해(탭이 들어간 커밋)는 이 레포의 `src/format-drift.ts` 게이트로 막는다(§3).

## 실측 근거 (이 판 / 리드 관찰 / omo 바이너리)
| 관측 | 결과 |
|---|---|
| 이 판(5.1.107)에서 TS 파일 `write`/`edit` 후 탭 유지 | 탭 그대로, mtime 변경 없음 (여러 회) |
| 워크트리 cwd 의 `bun delay3.ts`(줄마다 600ms) 속 탭 파일 | START 1 → AFTER 1 |
| 워크트리 cwd `biome format --write x.ts` | 로그인 PATH 에 biome 없음 (`bash -lc which biome` → not found) |
| 레포 cwd, 레포 파일 `biome format --write` | 탭 → **공백**, exit 0 (`biome.jsonc` 적용) |
| 설정 없는 디렉터리에서 `biome format --write` (탭 파일) | 탭 → **`\t` 유지** (biome 2.6.8 기본값) |
| 설정 없는 디렉터리에서 공백 2칸 파일 `biome format --write` | **`\t` 로 바꾼다** (설정 없으면 들여쓰기 정규화 안 함) |
| 워크트리 cwd, 파일이 저장소 밖 | `path is expected to be under the root` |
| `omo.js` `g1()` | `args:["format","--write"]`, 플래그 없음 |
| `omo.js` `w1()` 종료코드 0 이외 | `PX(e,l)` 로 원문 복원 → `{status:"unchanged"}` |
| `/Users/jib/.omo/omo.jsonc` | `formatOnMutation` 없음 → 기본 `{mode:"best-effort",maxFileBytes:1048576,timeoutMs:3000}`, `strict` 스키마라 `config:` 키 불가 |
| `/Users/jib/.omo/agent/hooks.json` | `PreToolUse` 만, `PostToolUse` 없음(화면의 PostToolUse 는 omo 내장 훅 런처) |

## 재현 절차
1. 워크트리에서 탭 파일을 만든다.
   ```
   printf 'export const z = {\n\tb: 2,\n};\n' > zz-probe-tab.ts
   ```
2. (a) 편집 tool 로 고친 뒤 다음 tool call 을 한다 → 이 판: 탭 그대로.
   (b) cwd 가 워크트리인 `bun` 스크립트에서 600ms 기다리며 탭 수를 센다 → 이 판: 변화 없음.
3. `sed -n l zz-probe-tab.ts` 로 줄 앞 `\t` 를 확인한다.
4. PATH 에 `<부모>/node_modules/.bin` 을 넣은 **새 판**에서 같은 편집을 반복한다. 이미 띄운 판은 PATH 가 고정이라 반영되지 않는다.

## 회피 절차 (2026-12-13 두 레인에서 통과)
편집 → 포맷 → 검사 → 커밋 → push 를 **한 bash 호출**로 묶으면 훅이 tool call 사이에 끼어들 틈이 없다. 포맷은 레포 설정으로 직접 돌린다.
```bash
cd <worktree> && printf '...' > src/x.ts && /Users/jib/dori-superagent/node_modules/.bin/biome format --write src/x.ts \
  && /Users/jib/dori-superagent/node_modules/.bin/biome check . && git add -A && git commit -qm "..." && git push
```
탭 검사는 `grep -P` 대신 `sed -n l file | grep '^\\t'` 로 한다.

## 고칠 곳 (omo) — 지브 승인 필요, 바이너리는 손대지 말 것
1. **레시피에 들여쓰기 플래그**: `g1()` 의 `args` 를 `["format","--write","--indent-style=space","--indent-width=2"]` 로. 5.1.106 과 5.1.107 두 곳에 같은 패치가 필요하고, 5.1.106 은 업데이터가 덮어쓴다.
2. **실패를 조용히 넘기지 않기**: `w1()` 의 `{status:"missing"}`/`"unchanged"` 가 그대로 돌아오면 판은 포맷이 돈 줄 안다. 상태 줄에 `format: missing biome` 한 줄을 남긴다.
3. **cwd 정책**: 설정 루트 밖 파일을 받으면 biome 이 `path is expected to be under the root` 로 죽는다. 그때는 원문을 그대로 두지 말고(exit≠0 복원 경로가 있다) 로그를 남긴다.

## 이 레포 고침 (`src/format-drift.ts`, PR 후보)
- `formatTargets(argv, cwd)`: 큐에 들어간 biome argvs(`format --write ...`) 에서 쓸 파일 목록을 뽑는다. `--stdin-file-path` 는 파일로 바꾸지 않는다.
- `assertFormatQueue(argv, which)`: 스폰할 바이너리가 PATH 에 없고 절대 경로면 그 argv 를 돌려준다. `sh -c` 실행도 같이 잡는다.
- 시험 `test/format-drift.test.ts`: 레포 설정 아래 탭 파일은 공백으로 바뀌고 탭 0, 설정 없는 디렉터리에서는 탭 유지, 고친 파일은 `biome check` 통과.
xx