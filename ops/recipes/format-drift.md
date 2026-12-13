# 포맷 드리프트: 편집 뒤 자동 포맷이 들여쓰기를 탭으로 되돌린다 (2026-12-13)

## 정정
- 앞서 "biome 이 PATH 에 없어 포맷이 조용히 끝난다 / 포맷 0회" 는 틀렸다. 레인 세션 로그에 `(OmO) auto-formatted src/live-repo.ts with biome (+41/-41 lines)` 같은 성공 기록이 50건 있다(`~/.omo/agent/sessions/--Users-jib-.dori-superagent-worktrees-fixer-brief-live-path--/2026-12-13T18-13-22-743Z_*.jsonl`).
- omo 의 `w1()` 은 `h0(["biome"], root)` 로 바이너리를 해석한다. 그래서 PATH 에 없어도 biome 패키지 마커가 보이는 트리면 `node_modules/.bin/biome` 을 찾아 실행한다. 이 판이 포맷 0회였던 이유는 이 판 cwd(`/Users/jib/.dori-superagent`, `package.json`·`node_modules` 없음)에서 그 마커를 못 찾았기 때문이고, biome 이 PATH 에 없어서가 아니다.

## 확정한 것
1. **포매터**: omo 플러그인 `~/.omo/binary-runtime/5.1.107/plugin/extensions/omo.js` 의 `lsp` 확장 `f2()` → `w1()`. dori 레포 코드가 아니다.
2. **어느 파일을 고치는가**: `c1(tool 입력)` 이 편집한 파일 경로. tool 이 상대 경로를 주면 `WX(o, c)` 로 **세션 cwd**(`register` 의 `n.cwd ?? process.cwd()`) 기준 절대 경로가 된다.
3. **레시피**: `g1(markers(o), file, …)` 는 `markers(o)` = **cwd 디렉터리 목록**에 `biome.jsonc` 가 있으면 `{command:"biome", args:["format","--write"]}` 를 고른다(플래그 없음).
4. **실행**: `w1` 이 `spawn(bin, ["format","--write",absFile], {cwd: o})` — 즉 **cwd = 세션 cwd** 이고, biome 은 설정을 cwd 에서 위로 올라가며 찾는다.
5. 그래서 "설정을 못 읽고 탭" 이 나는 조건은 biome 이 설정을 못 찾는 위치에서 돌 때뿐이다. biome 2.6.8 실측(이 판):
   - 설정 있는 디렉터리(cwd=파일 위치): 탭 → **공백** (`biome.jsonc` 적용)
   - 설정 없는 디렉터리: 탭 유지, **공백 2칸 파일은 탭으로 바뀐다**
   - 공백 2칸·탭 파일이 모두 `check` 실패 → 앞의 `fixer-brief-live-path` 레인은 그 상태로 커밋 직전까지 갔다.
6. `formatOnMutation` 은 `~/.omo/omo.jsonc` 에 없어 기본 `{mode:"best-effort", maxFileBytes:1048576, timeoutMs:3000}` 로 돈다. 스키마가 `strict` 라 환경변수로 cwd 나 config 를 바꿀 수 없다.

## spawn cwd 확정 (omo.js 원문)
hook 은 둘이고, 둘 다 `register(n, r)` 의 `n` 에서 **세션 cwd** 를 잡는다:

```
register(n,r){ ... let i = n.cwd ?? process.cwd(), o = e.postEdit?.runDiagnostics ?? m2(i, ...), a = pO(() => e.formatter ?? function(e={}){ ... return async function(i, o, a="anonymous"){ ... } }) ... }
  postEdit 포매터 훅:   a.get()(s, n.cwd ?? process.cwd(), v2(i))        // spawn cwd = 세션 cwd
  진단 훅:              runDiagnostics: m2(process.cwd()), pX(..., {cwd:i, ...}) // 프로젝트 판정도 세션 cwd
```

`w1(file, recipe, cwd, ...)` 의 cwd 는 그래서 **그 판의 세션 cwd**(= 레인 cwd)이고, `spawn(bin, ["format","--write",absFile], {cwd})` 로 그대로 넘어간다. 설정 탐색은 `ov({cwd: i})` 이므로 같은 cwd 를 본다.

## 레인 세션 기록으로 본 cwd
`sessions/--Users-jib-.dori-superagent-worktrees-fixer-brief-live-path--/2026-12-13T18-13-22-743Z_*.jsonl` 에 `"cwd":"/Users/jib/.dori-superagent/worktrees/fixer-brief-live-path"` 가 처음부터 찍혀 있다(3회). 그 판의 편집 대상은 `live-repo.ts`, `live-repo.test.ts`(상대명으로만 나온다).

## 그래서 고칠 곳의 판정
- spawn cwd 가 워크트리이고 워크트리에 `biome.jsonc` 가 있으면 biome 이 설정을 읽어 공백을 낸다 → 그때는 탭이 날 수 없다(w1 의 cwd 가 정확히 그 세션 cwd 라면).
- 탭이 난 로그에는 `auto-formatted` 이 찍혔고(rc=0), cwd 실패 계열은 rc≠0 이라 `PX` 로 원문 복원 + `unchanged` 가 된다. 따라서 탭 브랜치가 정상 cwd 로 돈 실행이라는 모순이 남는다.
- **고칠 곳은 여기서 omo.js 로 확정 가능한 부분까지만**: (a) 레시피 `g1()` 이 플래그 없이 biome 을 부르고, (b) 실행·설정 판정 모두 세션 cwd 에 묶여 있어 cwd 밖 파일·다중 루트에서 설정을 못 본다. 둘 다 바이너리 패치안으로만 낸다(지브 승인 필요). dori 레포에서 닫을 수 있는 것은 "탭이 들어간 커밋을 막는 게이트"뿐이고, 그 게이트는 PR #102 에 있다.
- **남은 한 다리(미확인)**: 탭 브랜치를 만든 실제 argv/cwd 조합. 이 판에서 세 가지를 더 확인했다:
  1. 이 판의 후크 자체는 실행된다 — 이 판이 훅이 고친 cwd(`/Users/jib/.cache/session-cwd-probe/session-178`)의 탭 파일을 편집해도 변하지 않았고, 이 판이 만든 파일(`src/format-drift.ts`)에 comment-checker 출력이 붙어 들어온 것이 그 증거다.
  2. 실패 레인과 같은 런타임(5.1.107)·같은 모델(vibe150/vibe-deepseek)·같은 세션 cwd 형식(`/Users/jib/.dori-superagent/worktrees/<lane>`)에서 이 판은 포맷 0회, 실패 레인은 포맷 50회.
  3. 그래서 남은 변수는 판을 띄운 세션 구성(패키지·플래그) 또는 판 시작 전후의 설정 차이다. 새 판을 탭 디렉터리 cwd 로 띄워 같은 편집을 해봐야 닫힌다(fleet transport 가 연결되지 않아 이 판에서는 못 띄웠다).
- 참고: `vault-launchd-keychain-timeout` 레인도 같은 시각대에 탭 오염 544줄을 겪고 `3fae586` 으로 수동 복구했고, 그 사이 `auto-formatted src/vault.ts with biome` 이 찍혀 있다 — 실패는 한 레인이 아니라 그 시각대의 판들에서 났다.


## 재현/확인 절차
```
printf 'export const z = {\n\tb: 2,\n};\n' > zz-probe-tab.ts
# (a) 편집 tool 로 고친 뒤 다음 tool call → 이 판: 탭 그대로
# (b) cwd 가 워크트리인 bun 스크립트로 600ms 기다리며 탭 수를 센다 → 이 판: 변화 없음
sed -n l zz-probe-tab.ts   # 줄 앞 \t 확인
```
biome 만 직접 확인:
```
cd <설정 있는 dir> && <repo>/node_modules/.bin/biome format --write x.ts && sed -n l x.ts
```

## 회피 절차 (2026-12-13 두 레인에서 통과)
편집 → 포맷 → 검사 → 커밋 → push 를 **한 bash 호출**로 묶으면 훅이 tool call 사이에 끼어들 틈이 없다. 포맷은 레포 설정으로 직접 돌린다.
```bash
cd <worktree> && printf '...' > src/x.ts && /Users/jib/dori-superagent/node_modules/.bin/biome format --write src/x.ts \
  && /Users/jib/dori-superagent/node_modules/.bin/biome check . && git add -A && git commit -qm "..." && git push
```
탭 검사는 `grep -P` 대신 `sed -n l file | grep '^\\t'` 로 한다.

## 고칠 곳 (omo) — 지브 승인 필요, 바이너리는 손대지 말 것
1. **레시피에 들여쓰기 플래그**: `g1()` 이 돌려주는 `args` 를 `["format","--write","--indent-style=space","--indent-width=2"]` 로. 5.1.106·5.1.107 두 곳에 필요하고 5.1.106 은 업데이터가 덮어쓴다.
2. **실패를 조용히 넘기지 않기**: `w1()` 의 `{status:"missing"}` 를 상태 줄에 `format: missing biome` 한 줄로 남긴다.
3. **cwd 와 파일 위치가 다르면 건너뛰기**: `path.dirname(file)` 이 `o`(=cwd) 아래가 아닌데 cwd 에 설정이 있으면 포맷하지 않는 게 안전하다.

## 이 레포 고침 (`src/format-drift.ts`, PR #102)
- `formatTargets(argv, cwd)`: 큐에 들어간 biome argvs(`format --write ...`)에서 쓸 파일 목록을 뽑는다.
- `assertFormatQueue(argv, which)`: PATH 에 없는 절대경로 바이너리(및 `sh -c` 실행)를 돌려준다.
- 시험 `test/format-drift.test.ts`: 레포 설정 아래 탭 → 공백·탭 0, 설정 없으면 탭 유지, 고친 파일 `biome check` 통과.
