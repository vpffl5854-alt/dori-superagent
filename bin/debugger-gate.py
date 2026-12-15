#!/usr/bin/env python3
"""개발자 도구(디버거) 차단 게이트.

이 맥에는 개발자 도구 권한이 없다. lldb/debugserver 를 띄우면 macOS 가
"Developer Tools Access ... 디버깅하려면 암호" 창을 띄우고, 그 창이 고아로 남아
맥손 자가 시험을 계속 실패시킨다(2026-12-15 hunt-bun-50711 사고).

그래서 디버거를 새로 띄우는 명령은 여기서 막는다. 이미 떠 있는 것을 보는
ps/grep 조회는 막지 않는다.
"""
import json
import re
import sys

from typing import Optional


RUN_PATTERNS = [
    (re.compile(r"(^|[;&|(`\n]|\s)(sudo\s+)?(xcrun\s+)?lldb(-server)?(\s|$)", re.I), "lldb"),
    (re.compile(r"(^|[;&|(`\n]|\s)(sudo\s+)?(xcrun\s+)?debugserver(\s|$)", re.I), "debugserver"),
    (re.compile(r"lldb-server\b", re.I), "lldb-server"),
    (re.compile(r"BUN_DEBUGGER\s*=", re.I), "BUN_DEBUGGER (테스트가 lldb-server 를 띄운다)"),
]

READ_ONLY = [
    re.compile(r"^\s*(ps|pgrep|grep|rg|cat|head|tail|less|wc|ls|find)\b"),
]


def flatten(value) -> str:
    if isinstance(value, str):
        return value
    if isinstance(value, dict):
        return " ".join(flatten(v) for v in value.values())
    if isinstance(value, list):
        return " ".join(flatten(v) for v in value)
    return ""


def find_command(text):
    # type: (str) -> Optional[str]
    for pattern, label in RUN_PATTERNS:
        m = pattern.search(text)
        if not m:
            continue
        line_start = text.rfind("\n", 0, m.start()) + 1
        segment = text[line_start : m.start()]
        if any(p.match(segment) for p in READ_ONLY):
            continue
        return label
    return None


def main() -> int:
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

    text = flatten(payload.get("tool_input") or payload.get("input") or payload)
    label = find_command(text)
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
