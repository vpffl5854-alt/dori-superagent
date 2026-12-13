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

## 레인 세션 기록
- `"cwd":"/Users/jib/.dori-superagent/worktrees/fixer-brief-live-path"` 가 세션 시작부터 찍혀 있다(3회).
- `"modelId":"vibe-deepseek"`, 프로세스는 `~/.omo/binary-runtime/5.1.107/omo ... --model vibe150/vibe-deepseek` — 이 판과 같은 런타임·같은 모델이다.

## 아직 못 닫은 다리 (그대로 적는다)
- spawn cwd 가 워크트리이고 워크트리에 `biome.jsonc` 가 있으면 biome 이 설정을 읽어 공백을 낸다. 그래서 위 5·6 의 어떤 경로로도 "rc=0 + 탭" 조합이 나오지 않는데, 로그는 `auto-formatted`(rc=0)을 50회 남겼다.
- 이 판에서 확인한 것: (a) 이 판의 후크 자체는 실행된다(comment-checker 출력이 이 판이 만든 파일에 찍혀 들어오고, 이 판이 훅이 고친 cwd `/Users/jib/.cache/session-cwd-probe/session-178` 의 탭 파일을 편집해도 변하지 않음), (b) 같은 런타임·같은 모델·같은 cwd 형식인데 이 판은 포맷 0회, (c) 프로세스 환경변수에 `OM_LSP`/`OMO_LSP` 흔적 없음.
- 그래서 남은 변수는 판을 띄운 세션 패키지 구성 또는 판 시작 전후의 설정 차이다. **탭 디렉터리를 cwd 로 띄운 새 판 하나**에서 같은 편집을 하면 닫히는데, fleet transport 가 연결되지 않아 이 판에서는 새 판을 띄울 수 없었다.

## 고칠 곳 판정
- **omo.js (바이너리, 지브 승인 필요, 수정 금지)**: 아래 패치안으로 고칠 곳.
  1. `g1()` 의 biome `args` 에 들여쓰기 플래그를 붙인다: `["format","--write","--indent-style=space","--indent-width=2"]` (5.1.106·5.1.107 두 곳, 5.1.106 은 업데이터가 덮어쓴다).
  2. `w1()` 의 `{status:"missing"}`·`"unchanged"` 를 상태 줄에 한 줄로 남긴다(`format: missing biome`).
  3. 파일이 spawn cwd(=설정 루트) 밖이면 포맷을 건너뛰거나 `--config-path` 로 파일 쪽 설정을 지정한다.
- **dori 레포**: 코드로 고칠 것이 없어 이 문서만 남긴다. 탭이 들어간 커밋을 막는 게이트가 필요해지면 별도 PR 로 요청한다.

## 재현 절차
```
printf 'export const z = {\n\tb: 2,\n};\n' > zz-probe-tab.ts
# 편집 tool 로 한 줄 고친 뒤 다음 tool call 을 한다.
sed -n l zz-probe-tab.ts   # 줄 앞 \t 로 판정
```
biome 단독 확인(설정 유무만 다르게):
```
cd <설정 있는 dir> && <repo>/node_modules/.bin/biome format --write x.ts && sed -n l x.ts   # 탭 → 공백
cd <설정 없는 dir> && <repo>/node_modules/.bin/biome format --write x.ts && sed -n l x.ts   # 탭 유지, 공백→탭
```

## 회피 절차 (2026-12-13 두 레인에서 통과)
편집 → 포맷 → 검사 → 커밋 → push 를 **한 bash 호출**로 묶으면 훅이 tool call 사이에 끼어들 틈이 없다. 포맷은 레포 설정으로 직접 돌린다.
```bash
cd <worktree> && /Users/jib/dori-superagent/node_modules/.bin/biome format --write <files> \
  && /Users/jib/dori-superagent/node_modules/.bin/biome check . && git add -A && git commit -qm "..." && git push
```
탭 검사는 `sed -n l file | grep '^\\t'` 로 한다(`grep -P` 는 macOS 에 없다).
