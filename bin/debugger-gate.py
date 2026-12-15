#!/usr/bin/env python3
"""개발자 도구(디버거) 차단 게이트 — omo PreToolUse 훅(~/.omo/agent/hooks.json)이 부른다.

이 맥에는 개발자 도구 권한이 없다. lldb/debugserver 를 띄우면 macOS 가
"Developer Tools Access ... 디버깅하려면 암호" 창을 띄우고, 그 창이 고아로 남아
맥손 자가 시험을 계속 실패시킨다(2026-12-15 hunt-bun-50711 사고).

그래서 디버거를 새로 띄우는 명령만 막는다. 명령을 ; && || | & 줄바꿈 $( ` ( 로 나눠 각 조각의 첫 낱말
(sudo·env·xcrun·exec·nohup·time·timeout N·VAR=값 을 걷어 낸 뒤)이 디버거인지 본다. 경로(/usr/bin/lldb)도 이름으로 본다.
find -exec 뒤, 따옴표로 감싼 실행 인자("lldb", '/…/debugserver')와 BUN_DEBUGGER= 도 막는다.
글 속에 이름만 들어간 것(git commit -m "lldb 금지", rg debugserver, ps aux | grep lldb)은 막지 않는다.
"""
import json
import os
import re
import shlex
import sys

DEBUGGERS = {"lldb", "lldb-server", "debugserver"}
WRAPPERS = {"sudo", "env", "xcrun", "exec", "command", "nohup", "time", "nice"}
SPLIT = re.compile(r"\$\(|`|\(|\)|&&|\|\||[;&|\n]")
QUOTED_ARGV = re.compile(r"""["'](?:[^"'\s]*/)?(lldb|lldb-server|debugserver)["']""")
ENV_DEBUG = re.compile(r"(^|\s)BUN_DEBUGGER\s*=")


def words(segment):
    try:
        return shlex.split(segment, posix=True)
    except ValueError:
        return segment.split()


def launches(segment):
    """이 조각이 디버거를 띄우면 그 이름, 아니면 None."""
    w = words(segment)
    while w:
        head = w[0]
        if re.match(r"^[A-Za-z_][A-Za-z0-9_]*=", head):
            if head.startswith("BUN_DEBUGGER="):
                return "BUN_DEBUGGER (테스트가 lldb-server 를 띄운다)"
            w = w[1:]
        elif os.path.basename(head) in WRAPPERS:
            w = w[1:]
        elif os.path.basename(head) == "timeout":
            w = w[2:]
        else:
            break
    if not w:
        return None
    name = os.path.basename(w[0])
    if name in DEBUGGERS:
        return name
    if name == "find" and "-exec" in w:
        i = w.index("-exec")
        if i + 1 < len(w) and os.path.basename(w[i + 1]) in DEBUGGERS:
            return os.path.basename(w[i + 1])
    return None


def find_command(cmd):
    if ENV_DEBUG.search(cmd):
        return "BUN_DEBUGGER (테스트가 lldb-server 를 띄운다)"
    for seg in SPLIT.split(cmd):
        hit = launches(seg)
        if hit:
            return hit
    m = QUOTED_ARGV.search(cmd)
    return m.group(1) if m else None


def command_of(payload):
    ti = payload.get("tool_input") or payload.get("input") or {}
    if isinstance(ti, str):
        return ti
    if isinstance(ti, dict):
        for k in ("command", "cmd", "script"):
            if isinstance(ti.get(k), str):
                return ti[k]
    return ""


def main():
    raw = sys.stdin.read()
    if not raw.strip():
        return 0
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError:
        return 0
    tool = payload.get("tool_name") or payload.get("tool") or ""
    if tool not in ("bash", "Bash", "monitor", "shell", "exec"):
        return 0
    label = find_command(command_of(payload))
    if label is None:
        return 0
    sys.stderr.write(
        f"DEBUGGER_GATE 거부: {label} 실행은 막혀 있다.\n"
        "이 맥에는 개발자 도구 권한이 없어 'Developer Tools Access' 암호 창이 뜨고,\n"
        "그 창이 남아 맥손 시험을 실패시킨다(2026-12-15 사고).\n"
        "디버거 없이 stderr 계측·로그로 확인해라.\n"
    )
    return 2


if __name__ == "__main__":
    sys.exit(main())
