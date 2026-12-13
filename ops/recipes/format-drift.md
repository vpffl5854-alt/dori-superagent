# 포맷 드리프트: 편집 뒤 자동 포맷이 들여쓰기를 탭으로 되돌린다 (2026-12-13)

이 문서는 원인 조사 결과다. 코드는 넣지 않았다 — 리드 지시("결론은 코드 수정이 아니라 원인 + 고칠 곳 + 패치안")에 맞춰, 레포에는 근거와 재현 절차만 남긴다.

## 정정
- 앞서 "biome 이 PATH 에 없어 포맷이 조용히 끝난다 / 포맷 0회" 는 틀렸다. 레인 세션 로그에 `(OmO) auto-formatted src/live-repo.ts with biome (+41/-41 lines)` 같은 성공 기록이 50건 있다(`~/.omo/agent/sessions/--Users-jib-.dori-superagent-worktrees-fixer-brief-live-path--/2026-12-13T18-13-22-743Z_*.jsonl`). `vault-launchd-keychain-timeout` 레인에도 `auto-formatted src/vault.ts` 4회가 있고 그 레인은 같은 시각대에 탭 544줄 오염을 `3fae586` 으로 수동 복구했다.
- omo 의 `w1()` 은 `h0(["biome"], root)` 로 바이너리를 해석한다. 그래서 PATH 에 없어도 biome 패키지 마커가 보이는 트리면 `node_modules/.bin/biome` 을 찾아 실행한다.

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
5. **biome 이 설정을 못 보는 위치**: 이 판 biome 2.6.8 실측 — 설정 있는 디렉터리는 탭→공백, 설정 없는 디렉터리는 탭 유지이면서 **공백 2칸 파일을 탭으로 바꾼다**. 파일이 cwd(=설정) 밖이면 `path is expected to be under the root` 또는 `nested root configuration` 으로 rc≠0.
6. **설정 노브 없음**: `formatOnMutation` 은 `~/.omo/omo.jsonc` 에 없어 기본 `{mode:"best-effort", maxFileBytes:1048576, timeoutMs:3000}`. 스키마가 `strict` 라 `config:` 키나 환경변수로 cwd·플래그를 바꿀 수 없다.
7. **`spawn(bin, …)` 은 env 를 넘기지 않는다**: `BX(d.command, d.args, {cwd: n, stdio: "ignore", shell: d.shell, windowsHide: true})`. 부모 환경이 그대로 상속되고, daemon(LSP) 경로도 이 폴백 전에는 `i(e)` 로 **파일 기준 프로젝트 루트**를 넘기므로(§2의 두 번째 인자) cwd 와 파일 루트가 갈릴 수 있다. 생략하면 `h0` 이 PATH 로 biome 을 찾는다.

## 레인 세션 기록
- `"cwd":"/Users/jib/.dori-superagent/worktrees/fixer-brief-live-path"` 가 세션 시작부터 찍혀 있다(3회).
- `"modelId":"vibe-deepseek"`, 프로세스는 `~/.omo/binary-runtime/5.1.107/omo ... --model vibe150/vibe-deepseek` — 이 판과 같은 런타임·같은 모델이다.

## 결정적 증거: 포매터는 tool 편집이 아니라 **셀 안에서 쓴 파일**에서 돈다
로그의 `auto-formatted`는 `eval` tool result 에 붙어 있다(`toolName:"eval"`, `Workspace files written during this cell (1), sent through the write hooks:\n- src/live-repo.ts\n[write hooks] src/live-repo.ts\n(OmO) auto-formatted ...`). 즉 레인은 `eval` 셀 안에서 레포 바이너리(`<repo>/node_modules/.bin/biome` 같은)나 스크립트로 파일을 썼고, 그 셀의 **cwd**(세션 cwd 가 아니라 셀이 고른 cwd)에서 저장한 파일에 같은 omo 포매터가 걸렸다.

## 왜 탭이 남았나는 이 판에서 닫혔다 (실측, 2026-12-14)
- 오염된 실물 `worktrees/fixer-brief-live-path/src/live-repo.ts` 는 지금도 탭 41줄(80줄 중)을 그대로 들고 있다. HEAD(`ec205e6`)판에 그때의 오염을 재현한 표본에서:
  - 들여쓰기만 탭으로 맞춘 같은 내용을 **git 저장소 안·레포 `biome.jsonc` 아래**에서 `biome format --write` 하면 rc=0, 탭→공백 2칸(`Formatted 1 file`). 로그의 `+41/-41` 과 같은 모양이다.
  - 같은 내용을 **설정 없는 디렉터리**에서 `biome check` 하면 `format` 위반이 **0건** → 탭 파일이 로컬 "검사"를 통과해 커밋된다.
  - 탭 버전은 `format` 위반, 공백 2칸 버전은 위반 0 — 차이는 들여쓰기뿐이다.
- 그래서 탭은 파일이 **포매터가 설정을 못 보는 위치(설정 없는 디렉터리·저장소 밖 scratch, 또는 spawn cwd 밖)** 에서 저장됐기 때문이다. 다만 설정 없는 디렉터리에서 biome CLI 는 `couldn't find an ignore file` 로 rc≠0 이라(`probe/` 실측), 그 위치의 포매터가 biome CLI 였다면 w1 의 복원 경로로 원문이 남았을 것이다. 즉 남은 모순은 "어느 포매터가 어떤 cwd 에서 돌았나" 하나다.
- 남은 변수는 면에 적힌 "어떤 cwd 로 그 셀을 돌렸나"다. 오염된 레인의 cwd 는 워크트리로 찍혀 있고, 이 판이 같은 워크트리에서 `format --write` 할 때 설정이 잡힌다 → 그 셀의 CLI(`biome` 이 아닌 다른 포매터인지)와 cwd. (fleet transport 미연결로 새 판 실험은 못 했다.)

## 고칠 곳 판정
- **omo.js (바이너리, 지브 승인 필요, 수정 금지)**:
  1. `g1()` 의 biome `args` 에 들여쓰기 플래그를 붙인다: `["format","--write","--indent-style=space","--indent-width=2"]` (5.1.106·5.1.107 두 곳, 5.1.106 은 업데이터가 덮어쓴다).
  2. `w1()` 의 `{status:"missing"}`·`"unchanged"` 를 상태 줄에 한 줄로 남긴다(`format: missing biome`).
  3. 파일이 spawn cwd(=설정 루트) 밖이면 포맷을 건너뛰거나 `--config-path` 로 파일 쪽 설정을 지정한다.
- **dori 레포**: 코드로 고칠 것이 없어 이 문서만 남긴다. 탭이 들어간 커밋을 막는 게이트가 필요해지면 별도 PR 로 요청한다.

## 재현 절차 (한 블록 = 한 bash 호출, 2026-12-13 두 레인에서 통과)
```bash
cd <worktree> && /Users/jib/dori-superagent/node_modules/.bin/biome format --write <files> \
  && /Users/jib/dori-superagent/node_modules/.bin/biome check . && git add -A && git commit -qm "..." && git push
```
탭 검사는 `sed -n l file | grep '^\\t'` 로 한다(`grep -P` 는 macOS 에 없다).
