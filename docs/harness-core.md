# Harness-Core: 맥손을 상태 기계 구조로 다시 짜기

설계서 원문은 `~/Desktop/아빠/devin/harness-core/BRIEF.md`. 지브 결정(2026-12-08, decisions.md)은 두 가지다.
새 프로그램을 만들지 않고 **맥손을 이 구조로 다시 짠다**. 브라우저는 **둘 다** 쓴다: 평소엔 지브 사파리(도리 손),
많이·빨리 돌릴 일만 Playwright 크롬(별도 프로필).

설계서는 Python·FastAPI·Pydantic 으로 예를 들었지만 맥손은 Bun/TypeScript 다. 같은 언어로 짜고, 이미 있는 것을
고쳐 쓴다. 이름만 새로 붙인 중복은 만들지 않는다.

## 1. 지금 맥손 (코드는 맥손 저장소 `vpffl5854-alt/macson` 의 `src/`, 맥에선 `~/macson`)

2026-12-16 맥손을 비공개 저장소로 떼어 냈다. 슈퍼도리에는 맥손을 찾아 불러 쓰는 `macson.ts`, 약속 파일
`macson-contract.ts`(맥손 `src/mac-host.ts` 와 글자까지 같아야 함), 배포가 맥손도 같이 받는 `deploy-side.ts` 만 남았다.

```
[슈퍼도리] 도리방 "맥 …" / dori-skill mac do --text G [--queue]
  └ macson.ts 가 ~/macson 을 찾아 macson.cli(host, …) 로 넘김 (host = MacHost, 약속은 macson-contract.ts)
[맥손 저장소 src/]
  └ mac-do.ts doAndReport
      ├ mac-quick.ts       빠른 명령(화면·볼륨·앱 열기): 모델 없이
      └ doGoal
          ├ learned.json   같은 말(goalKey)이 전에 성공했으면 그 순서대로(runTask), 모델 없이
          └ mac-goal.ts runGoal       ← 머리
              ├ 관문: planPrompt → parsePlan (할 수 있나 + 이정표 2~6개)
              ├ 턴 반복(MAX_TURNS 25): prompt → think → parseDecision → doAct / doWeb
              │    실패 수로 딥식 → 소넷(nextTier, DEEPSEEK_FAILS 2, SONNET_FAILS 3)
              ├ mac-acts.ts   앱 손(엔진 AX 누르기·메뉴·단축키·입력)
              ├ mac-web.ts    사파리 손(MacHost.browser → 슈퍼도리 browser-bridge.ts 127.0.0.1:47613 → 도리 손 확장)
              ├ mac-login.ts  로그인 순간만 사파리 앞으로, 저장 암호 고르기
              ├ mac-captcha.ts / mac-password.ts / mac-code.ts  캡차·맥 암호·인증번호는 지브에게
              └ hold → mac-jobs.ts submit  위험 단계(결제·삭제·보내기·게시)는 도리방 [진행]/[버리기]
맥손 mac-jobs.ts   큐(state/mac/queue), 승인 대기(pending), 멈춤 스위치(stop; 파일 위치는 약속 파일 stopFile)
맥손 mac-learn.ts  history.jsonl(밤 점검 재료), tips.json(앱마다 배운 요령 6개)
맥손 cli.ts        mac recipe save|run|list (recipes.json, 손으로 적은 순서)
맥손 mac-think.ts  딥식(MacHost.ask → omo tokenharbor) / 소넷(claude -p)
슈퍼도리 cli-mac.ts           `mac …` 명령을 맥손에 넘김(맥손이 없으면 맥손 기능만 꺼짐)
슈퍼도리 cli-approve.ts       dori approve iphone (아이폰 손의 승인)
슈퍼도리 macson-contract.ts   맥손 src/mac-host.ts 와 글자까지 같은 약속(멈춤 스위치 stopFile·stopWord 포함)
슈퍼도리 live-eval-scenarios.ts macHead  배포 관문: 맥손 머리 시험
```

## 2. 설계서 ↔ 지금 ↔ 할 일

| 설계서 | 지금 맥손 | 바꿀 것 |
|---|---|---|
| 의도 정리(Pydantic) | 관문 `parsePlan` 이 되나/안 되나와 이정표만 냄. 빠진 값이 있어도 그냥 시작 | 1단계: `Intent` 타입(할 일 종류·앱/사이트·값들·위험 여부). 빠진 값은 `missing` 으로 받아 구조화된 되묻기(도리방 글)로 멈춤 |
| 상태 기계 | `runGoal` 안 `for` 반복과 지역 변수들(acted, pageRead, fails …). 단계 이름이 없음 | 2단계: `IDLE→INTENT_RESOLVED→AUTH_VERIFIED→STEP_EXECUTION→HUMAN_APPROVAL_GATE→COMPLETED`(+`FAILED`). 허용된 이동만 되는 순수 함수, 단계 수·되돌림 한도, 매 이동을 history 에 기록 |
| 승인 게이트 | `hold`→`submit`(도리방 [진행]), `dangerousSteps`, 맥 암호 [🔐], 캡차 [풀었어], `dori approve iphone` | 그대로 쓴다. 상태 기계의 `HUMAN_APPROVAL_GATE` 가 이 셋을 부르는 한 곳이 됨 |
| 레시피·셀렉터 캐시 | `learned.json`(말 → 한 앱 누름 순서), `recipes.json`(손으로 저장), `tips.json` | 3단계: 한 파일 형식으로 합침. 버전(`v`)·앱/사이트·단계(이름·메뉴·키·웹 라벨)·기대값. 재생은 모델 없이, 한 단계라도 실패하면 그 자리에서 머리로 물러섬. 사파리 단계도 라벨로 저장 |
| 브라우저 실행기 | 사파리 도리 손(`mac-web.ts`), Playwright 는 SNS 수집(`sns-browser.ts`, 로그인 없음)만 | 4단계: `Executor` 모양 하나(`open/read/click/type`)에 사파리·크롬 둘. 기본 사파리, "많이·빨리" 일만 크롬(`~/.dori-superagent/chrome-profile`, playwright-core 1.65.1 고정). 크롬 프로필 로그인은 지브 몫 → 필요하면 리드에게 |
| 모바일 실행기 | 아이폰 손은 별도 레인(Derrors/iphone-control, 금요일 짝짓기 뒤) | 여기선 `Executor` 자리만 남김. 승인은 `dori approve iphone` 그대로 |
| API·MCP(localhost:8088) | 다리 `browser-bridge.ts`(127.0.0.1, 파일 열쇠), MCP 는 omo 연결용만 | 5단계: 맥손 창구를 Bun 서버로(127.0.0.1 만, 열쇠는 키체인 `src/vault.ts`). 일 넣기·상태 흐름 보기. MCP 도구(`mac_do`, `mac_status`)로 다른 에이전트가 씀 |
| 고정 시스템 프롬프트 | `prompt()` 가 목표·앱 목록을 맨 앞에 둠 → 매 턴 앞부분이 달라 캐시가 안 맞음 | 6단계: 바뀌지 않는 규칙·동작 설명을 앞에 고정(바이트 같게), 목표·화면·기록은 뒤로. 테스트로 앞부분 바이트 고정을 잡음 |

## 3. 안 바뀌는 것 (장부)

- 결제·삭제·게시·제출·보내기는 도리방 승인. 맥 암호 창·권한 창·시스템 설정 암호는 혼자 안 누름.
- 사이트 암호를 도리 쪽에 따로 저장하지 않음(사파리 저장 암호, 크롬은 그 프로필의 로그인만).
- 캡차는 자동으로 안 풂 → 도리방 [풀었어].
- 사파리는 로그인 순간 외엔 앞으로 안 가져옴. 키보드·마우스는 장부에 적힌 로그인 순간 예외만.
- 지브가 그 앱을 쓰는 중이면 기다림. 도리방 "멈춰"는 모든 단계 앞에서 읽음.

## 4. 단계 계획 (작은 PR 하나씩)

각 PR: 테스트(`bun run ci`) → `dori review` CLEAR → `dori merge` → 배포 뒤 맥손 머리 시험(`macHead`) 통과 확인.
맥손 본체를 바꾸는 단계는 맥손 저장소(`~/macson`)에서 그 저장소의 `bun run ci` 로 시험한다. 약속(`src/mac-host.ts`)을
바꾸면 슈퍼도리 `macson-contract.ts` 도 같은 글자로 같이 바꾼다.
한 PR 은 동작을 바꾸지 않는 정리, 그다음 PR 이 새 동작, 식으로 나눈다.

0. 이 문서.
1. 의도: `mac-intent.ts`(타입·파서·되묻기 글). 관문 프롬프트가 `params`·`missing` 도 내게 하고, `missing` 이 있으면
   손대기 전에 멈추고 도리방에 무엇이 필요한지 묻는다. 지금 관문의 되나/안 되나는 그대로.
2. (됨 2026-12-15) 상태 기계: `mac-state.ts`(순수: 상태·이동표·한도). `runGoal` 이 단계마다 `step()` 을 거치게 바꾼다. 턴 25·실패
   한도는 지금 값 그대로 옮기고, 되돌림(예: 실행→의도 다시) 한도 2.
   된 것: 의도 → 턴마다 실행(턴 25를 기계가 셈) → 끝/실패/진행 대기, 암호 창은 사람 관문을 거쳐 같은 턴으로 돌아오고,
   로그인 뒤엔 AUTH_VERIFIED 를 지난다. 지나온 길은 결과의 `trail`. 암호 창 처리는 `mac-goal-locks.ts` 로 옮김(동작 그대로).
   아직 기계를 안 거치는 것: 캡차·로그인 넘기기의 기다림(도우미 안에서 일어남), 의도로 되돌아가는 길(지금은 쓰는 곳 없음).
3. 레시피 캐시: `mac-recipes.ts`. `learned.json`·`recipes.json` 을 읽어 새 형식(`v: 1`)으로 옮김(옛 파일은 남김).
   재생 실패 → 머리로 물러섬은 지금도 되니 그 흐름을 상태 기계 위로 옮기고, 사파리 단계 재생을 더함.
4. 실행기: `executor.ts` 모양 + 사파리(지금 `mac-web.ts` 감쌈) + 크롬(`chrome-hand.ts`). 크롬은 의도가 `bulk` 일 때만.
5. 창구: 맥손 서버(127.0.0.1, 키체인 열쇠) + MCP 도구.
6. 프롬프트: 고정 앞부분 + 바뀌는 뒷부분, 바이트 고정 테스트.
