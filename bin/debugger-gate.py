#!/usr/bin/env python3
"""개발자 도구(디버거) 차단 게이트 — omo PreToolUse 훅(~/.omo/agent/hooks.json)이 부른다.

이 맥에는 개발자 도구 권한이 없다. lldb/debugserver 를 띄우면 macOS 가
"Developer Tools Access ... 디버깅하려면 암호" 창을 띄우고, 그 창이 고아로 남아
맥손 자가 시험을 계속 실패시킨다(2026-12-15 hunt-bun-50711 사고).

그래서 디버거를 새로 띄우는 명령만 막는다. 명령을 ; && || | & 줄바꿈 $( ` ( 로 나눠 각 조각의 첫 낱말
(sudo·env·xcrun·exec·nohup·time·timeout N·VAR=값 을 걷어 낸 뒤)이 디버거인지 본다. 경로(/usr/bin/lldb)도 이름으로 본다.
나눌 때 따옴표를 지킨다: 작은따옴표 안은 아무것도 실행되지 않고, 큰따옴표 안에서는 $( 와 ` 만 쪼갠다.
find -exec 뒤, 코드를 받는 자리(-e/-c/--eval/--print 문자열, spawn·exec·execFile·fork 뒤)의
따옴표 실행 인자("lldb", '/…/debugserver')와 BUN_DEBUGGER= 도 막는다.
글 속에 이름만 들어간 것(git commit -m "lldb 금지", echo "lldb", rg debugserver, ps aux | grep lldb)은 막지 않는다.
"""
import json
import os
import re
import shlex
import sys

DEBUGGERS = {"lldb", "lldb-server", "debugserver"}
WRAPPERS = {"sudo", "env", "xcrun", "exec", "command", "nohup", "time", "nice", "arch", "stdbuf"}
MEASURE_ONLY = {"nohup", "command"}
SEPARATORS = {"$(", "`", "(", ")", "&&", "||", ";", "&", "|", "\n"}
DOUBLE_QUOTED_SEPARATORS = {"$(", "`"}
# 글 한가운데 온 구분자($(·` 밖의 ; 등)는 새 명령이 아니라 앞 낱말에 이어지는 글자다.
SUBSTITUTION = "\x7f"
# 값 있는 옵션(-n 5, -o 값)의 값은 건너뛰고 실행 명령을 찾는다. None 이면 이 명령의 옵션은 모두 값 없음.
ARG_TAKING = {
    "xargs": {"-a", "-d", "-e", "-E", "-I", "-L", "-n", "-P", "-s"},
    "parallel": {"-j", "--jobs", "-S", "--sshlogin", "--sshloginfile", "--colsep", "--results"},
}
# timeout 은 옵션(-s SIG, -k N) 뒤에 기간(5, 30s) 하나를 먼저 걷어 내고 실행 명령을 본다.
TIMEOUT_OPTIONS = {"-s", "--signal", "-k", "--kill-after"}
# 러너 접두어의 하위 명령 낱말(uv run, pnpm exec …)은 그 자체가 프로그램이 아니다.
RUN_SUBCOMMANDS = {"run", "exec", "dlx", "x"}
SUBCOMMAND_OPTIONS = {
    "nice": {"-n", "--adjustment"},
    "sudo": {"-u", "-g", "-p", "-C", "-h", "-U"},
    "env": {"-u", "--unset"},
    "xcrun": {"-sdk", "--sdk", "-toolchain", "--toolchain"},
    "arch": {"-arch", "-m", "-e"},
    "stdbuf": {"-i", "-o", "-e", "--input", "--output", "--error"},
    "exec": {"-a"},
    "caffeinate": {"-t", "-w"},
    # 러너 접두어 뒤의 프로그램이 실제 명령 머리다(uv run python …, npx tsx …, pnpm exec node …).
    "uv": {"--python", "--project", "--directory", "--with"},
    "npx": {"-p", "--package"},
    "bunx": {"-p", "--package"},
    "poetry": set(),
    "pipx": set(),
    "pnpm": set(),
    "yarn": set(),
}
# 코드 문자열을 받아 실행하는 명령만 spawn·Popen 같은 호출을 실제로 띄운다. echo·grep·xargs 는 인자를 글로만 쓴다.
CODE_HOSTS = {
    "bun",
    "node",
    "deno",
    "Deno",
    "python",
    "python2",
    "python3",
    "perl",
    "ruby",
    "php",
    "osascript",
    "swift",
    "lua",
}
MAX_DEPTH = 4
# 호출 인자: spawn("lldb"), spawn(["lldb", ...]), execFile('/usr/bin/lldb'), subprocess.run(["lldb"]).
EXEC_CALLS = (
    "system(",
    "exec(",
    "shell_exec(",
    "passthru(",
    "popen(",
    "proc_open(",
    "execute(",
)
# 셸 문법 낱말. 명령이 오는 자리에서 걷어 낸 뒤 첫 낱말을 본다(for …; do lldb; done, if x; then lldb; fi).
SHELL_KEYWORDS = {"then", "do", "else", "elif", "if", "while", "until", "!", "time", "fi", "done", "esac"}
EXEC_NAMES = (
    "spawn",
    "spawnSync",
    "exec",
    "execSync",
    "execFile",
    "execFileSync",
    "fork",
    "run",
    "call",
    "Popen",
    "Command",
    "check_call",
    "check_output",
    "execv",
    "execve",
    "execvp",
    "execvpe",
    "execl",
    "execlp",
    "spawnv",
    "spawnve",
    "spawnvp",
    "spawnl",
    "posix_spawn",
    "posix_spawnp",
)
# 낱말 앞 경계(문장 시작 또는 이름 글자가 아닌 한 글자)는 모든 호출 쪽에서 잇는다. 앞 글자가 _ 인 check_call 도 잡는다.
ARG_HEAD = r'(?:^|[^A-Za-z0-9_$])%s\s*\(\s*(?:\[\s*|\{\s*[^{}\n]{0,60}?\[?\s*)?(["\'])([^"\']+)'
SHELLS = {"sh", "bash", "zsh", "dash", "ksh", "fish"}
EVAL_LIKE = {"eval", "source", "."}
AWK_LIKE = {"awk", "gawk", "mawk", "nawk"}
AWK_RUNS = ("system(", "sprintf(", "| getline", "close(", "fprintf(", "print |")
CODE_TOOLS = {"tsx", "ts-node", "Rscript", "lua", "npx", "bunx"}
CALL_SHAPE = re.compile("(spawn|exec|Popen|system|execute|Command|check_call|posix_spawn)")
CODE_OPTIONS = {"-e", "-c", "--eval", "--print", "-r", "--eval-file", "eval"}
# 끝이 따옴표인 낱말은 따옴표가 열린 채 잘린 조각이다: 값 없이 온 옵션(-p)을 값 있는 옵션의 옵션 값으로 보지 않는다.
TRAILING_VALUE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=|\d+$|&\d+$|['\"]$")
ASSIGNMENT = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*=")
# 코드 안에서 실행 이름처럼 보이는 문법 낱말(if exec else …). 실행 자리가 아니다.
SYNTAX_WORDS = {"if", "then", "else", "elif", "while", "for", "return", "print", "echo", "and", "or", "not", "in", "is", "lambda", "yield", "await", "async", "def", "class", "import", "from", "with", "as"}
ENV_DEBUG = re.compile(r"(^|\s)BUN_DEBUGGER\s*=")


def words(segment, quote=None, keep=False):
    """조각을 인자로 나눈다. 이 조각이 부모 명령의 따옴표 안에서 시작하면 그 상태를 앞에 되살려 shlex 가 균형을 맞추게 한다.

    글 끝에 남은 따옴표는 이 조각에서 닫히지 않은 따옴표다(lldb -p "$(pgrep …)" 의 앞 조각은 lldb -p " ).
    그 따옴표를 짝지어(앞에 열린 것이 없으면 앞에, 끝에 열린 것이 아니면 끝에) 닫는다.
    작은따옴표 조각은 모두 글이라 따옴표를 떼고 읽는다.
    """
    if keep:
        return _split(segment)
    replaced = segment.replace(SUBSTITUTION, "")
    segment = replaced
    if segment.endswith("'") or quote == "'":
        return _split(segment.replace("'", ""))
    if segment.endswith('"'):
        segment = segment + '"'
    elif quote == '"' or (quote is None and segment.count('"') % 2 == 1):
        segment = '"' + segment
        if segment.count('"') % 2 == 1:
            segment = segment + '"'
    return _split(segment)


def _split(text):
    lexer = shlex.shlex(text.lstrip(), posix=True)
    lexer.whitespace_split = True
    try:
        return list(lexer)
    except ValueError:
        return text.split()


def backtick_end(text, start):
    i = start + 1
    n = len(text)
    while i < n:
        if text[i] == "\\":
            i += 2
            continue
        if text[i] == "`":
            return i + 1
        i += 1
    return n


def subst_end(text, start):
    depth = 1
    quote = None
    i = start + 2
    n = len(text)
    while i < n:
        ch = text[i]
        if quote == "'":
            if ch == "'":
                quote = None
            i += 1
            continue
        if quote == '"':
            if ch == '"':
                quote = None
            i += 1
            continue
        if ch in "'\"":
            quote = ch
            i += 1
            continue
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                return i + 1
        i += 1
    return n


HEREDOC = re.compile("<<-?\\s*[\"']?(\\w+)[\"']?")
HERESTRING = re.compile("<<<")


def strip_heredocs(cmd):
    lines = cmd.split(chr(10))
    kept = []
    bodies = []
    k = 0
    while k < len(lines):
        line = lines[k]
        kept.append(line)
        if HERESTRING.search(line):
            k += 1
            continue
        m = HEREDOC.search(line)
        if not m:
            k += 1
            continue
        mark = m.group(1)
        body = []
        k += 1
        while k < len(lines) and lines[k].strip() != mark:
            body.append(lines[k])
            k += 1
        bodies.append(chr(10).join(body))
        k += 1
    return chr(10).join(kept), bodies


def split_unquoted(text, separators=SEPARATORS):
    """따옴표 밖에서만 구분자로 쪼갠다. 작은따옴표 안은 쪼개지 않고, 큰따옴표 안은 $( 와 ` 만 쪼갠다(실제로 실행된다).

    조각마다 (글, 그 조각이 시작할 때 열려 있던 따옴표) 를 들려준다. 큰따옴표 안의 $( 로 가른
    조각은 따옴표가 중간에 끊기므로, 그 뒤 조각은 열린 따옴표 상태를 이어받아 읽어야 `sh -c '...'`
    인자가 온전히 남는다(echo "$(sh -c 'lldb ./a')"). 조각 글에는 닫히지 않은 앞쪽 따옴표가 남는다.
    """
    pieces = []
    buf = []
    quote = None
    depth = 0
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        pair = text[i : i + 2]
        opens_group = ch == '{' and quote is None and (not buf or (buf[-1][-1:].isspace() if buf[-1] else False))
        if opens_group:
            depth += 1
        elif ch == '}' and quote is None and depth:
            depth -= 1
        if quote == "'":
            buf.append(ch)
            if ch == "'":
                quote = None
            i += 1
            continue
        if quote is None and ch in "'\"":
            quote = ch
            buf.append(ch)
            i += 1
            continue
        if ch == '"' and quote == '"':
            quote = None
            buf.append(ch)
            i += 1
            continue
        if pair == '$(' and (quote is None or quote == '"'):
            joined = "".join(buf).split()
            buf.append(SUBSTITUTION)
            pieces.append(("".join(buf), quote))
            end = subst_end(text, i)
            for seg, q in split_unquoted(text[i + 2 : end - 1], separators):
                pieces.append((seg, q))
            buf = [SUBSTITUTION] if joined else []
            i = end
            continue
        if ch == '`' and (quote is None or quote == '"'):
            joined = "".join(buf).split()
            buf.append(SUBSTITUTION)
            pieces.append(("".join(buf), quote))
            end = backtick_end(text, i)
            for seg, q in split_unquoted(text[i + 1 : end - 1], separators):
                pieces.append((seg, q))
            buf = [SUBSTITUTION] if joined else []
            i = end
            continue
        if pair in separators and (quote is None or pair in DOUBLE_QUOTED_SEPARATORS):
            if depth:
                pieces.append(("".join(buf), quote))
                buf = []
            else:
                pieces.append(("".join(buf), quote))
                buf = [" "] if any(b.strip() for b in buf) else []
            i += 2
            continue
        if ch in separators and (quote is None or ch in DOUBLE_QUOTED_SEPARATORS):
            if depth:
                pieces.append(("".join(buf), quote))
                buf = []
            else:
                pieces.append(("".join(buf), quote))
                buf = [" "] if any(b.strip() for b in buf) else []
            i += 1
            continue
        if ch == '\\' and quote != "'":
            buf.append(text[i : i + 2])
            i += 2
            continue
        buf.append(ch)
        i += 1
    pieces.append(("".join(buf), quote))
    return pieces


def bare(word):
    """낱말을 감싼 따옴표를 벗긴 모양."""
    word = word.replace(SUBSTITUTION, "") if SUBSTITUTION in word else word
    if len(word) >= 2 and word[0] == word[-1] and word[0] in "'\"":
        return word[1:-1]
    return word


TMUX_OPTIONS = {"-c", "-f", "-L", "-S", "-T", "-s", "-n", "-t", "-x", "-y", "-e"}
RUNNERS = {"osascript", "tmux", "screen", "script", "watch"}

def code_flag(word):
    flag = bare(word)
    return flag in CODE_OPTIONS and flag != "-c"

def sh_flag(word):
    flag = bare(word)
    return flag == "-c" or (flag.startswith("-") and not flag.startswith("--") and "c" in flag[1:])


def sh_code(args):
    """sh -c 다음 인자는 그대로 코드다(따옴표는 이미 벗겨져 있다). 그 뒤 인자는 sh 의 $0·$1 이다."""
    for i, arg in enumerate(args):
        if sh_flag(arg) and i + 1 < len(args):
            return args[i + 1]
    return None


def runner_sources(name, args):
    """인용 인자로 띄우는 러너가 실행할 문자열들. watch·script·tmux new -d·screen -dm·osascript -e."""
    args = [bare(a) for a in args if a]
    if not args:
        return []
    if name == "watch":
        found = []
        skip = False
        for arg in args:
            if skip:
                skip = False
                continue
            if arg in ("-n", "--interval"):
                skip = True
                continue
            if arg.startswith(("-n", "--interval=")):
                continue
            found.append(arg)
        joined = " ".join(found)
        return [joined.replace('"', " ").strip() if joined[:1] in "\"'" else joined]
    if name == "script":
        logs = {"/dev/null"}
        rest = [a for a in args if not a.startswith("-") and a not in logs]
        return [" ".join(rest)] if rest else []
    if name == "tmux":
        sub = []
        skip = False
        for arg in args:
            if skip:
                skip = False
                continue
            if arg in TMUX_OPTIONS:
                skip = True
                continue
            if arg.startswith("-"):
                continue
            if not sub:
                sub = [arg]
                continue
            sub.append(arg)
        rest = [a for a in sub[1:] if not a.startswith("-")]
        return [rest[0]] if rest else []
    if name == "screen":
        skip = False
        for j, arg in enumerate(args):
            if skip:
                skip = False
                continue
            if arg == "-X":
                return [" ".join(args[j + 1 :])] if args[j + 1 :] else []
            if arg.startswith("-dm") or arg in ("-S", "-t"):
                skip = True
                continue
            if not arg.startswith("-"):
                return [arg]
        return []
    found = []
    for j, arg in enumerate(args):
        if arg == "-e" and j + 1 < len(args):
            found.append(args[j + 1])
    if not found and name == "osascript":
        scripts = [a for a in args if not a.startswith(("-", "/"))]
        found = [" ".join(scripts)] if scripts else []
    return found

def code_sources(name, args):
    """이 명령에서 코드로 실행되는 문자열들. sh 계열이면 스크립트 한 덩이, 코드를 받는 명령만 코드 옵션 뒤 전부."""
    if name in SHELLS:
        script = sh_code(args)
        return [script] if script is not None else []
    if name in EVAL_LIKE:
        return [" ".join(args)] if args else []
    if name in AWK_LIKE:
        for a in args:
            if a and not a.startswith("-"):
                return [a]
        return []
    if name not in CODE_HOSTS:
        return []
    found = []
    i = 0
    while i < len(args):
        arg = args[i]
        opt, eq, inline = arg.partition("=")
        if opt in CODE_OPTIONS:
            if eq:
                found.append(inline)
            else:
                rest = [a for a in args[i + 1 :] if not TRAILING_VALUE.match(a)]
                if rest:
                    found.append(" ".join(rest))
            i += 1
            continue
        if arg.startswith(("-e", "-c")) and len(arg) > 2:
            found.append(arg[2:])
        i += 1
    return found


def invokes_program(text):
    """이 글에 프로그램을 직접 넘기는 호출(spawn·execFile·Popen 등)이 있으면 True."""
    return any(re.search(ARG_HEAD % name, text) for name in EXEC_NAMES)


def executed_words(words_after_command, arg_options):
    """옵션·변수 대입을 걷어 내고 이 명령이 실제로 실행하는 낱말들."""
    j = 0
    while j < len(words_after_command):
        arg = words_after_command[j]
        if arg == "--":
            j += 1
            continue
        if arg.startswith("-"):
            j += 1 if arg_options is None or arg not in arg_options else 2
            continue
        if ASSIGNMENT.match(arg):
            j += 1
            continue
        return words_after_command[j:]
    return []


def shell_code_check(queue, depth):
    code_at = [j for j, t in enumerate(queue) if j and sh_flag(bare(t))]
    if not code_at:
        return None
    source = sh_code([bare(u) for u in queue[1:]])
    if not source:
        return None
    hit = find_command(source, depth + 1, True)
    if hit:
        return hit
    return find_command(" ".join(bare(u) for u in queue[code_at[0] + 1 :]), depth + 1, True)


def skip_past_code(args):
    for i, arg in enumerate(args):
        if sh_flag(bare(arg)):
            return [t for t in args[i + 2 :] if t]
    return [t for t in args if t]


def embedded_shell(queue):
    queue = [t for t in queue if t and t != SUBSTITUTION]
    for k, t in enumerate(queue):
        if os.path.basename(bare(t).lstrip("'").lstrip('"')) not in SHELLS:
            continue
        if not any(sh_flag(bare(u)) for u in queue[k + 1 :]):
            continue
        source = sh_code([bare(u) for u in queue[k + 1 :]])
        if source:
            hit = find_command(source, MAX_DEPTH, True)
            if hit:
                return hit
    return None


def runner_fragment(name, segment):
    if name == "osascript":
        script = re.sub(r"[\"']", " ", segment.split("shell script", 1)[-1])
        return next((w for w in script.split() if os.path.basename(w) in DEBUGGERS), None)
    for a, b in re.findall(r"'([^']*)'|\"([^\"]*)\"", segment):
        hit = find_command(a or b, MAX_DEPTH, True)
        if hit:
            return hit
    return None


def quoted_executable(segment):
    plain = [t.replace('"', "") for t in segment.replace(SUBSTITUTION, "").split()]
    for i, tok in enumerate(plain):
        name = os.path.basename(tok)
        if name in DEBUGGERS:
            return name
        if name in SHELLS or name in EVAL_LIKE:
            source = sh_code([bare(u) for u in plain[i + 1 :]]) if name in SHELLS else " ".join(plain[i + 1 :])
            return find_command(source, MAX_DEPTH, True) if source else None
        if name in RUNNERS:
            for source in runner_sources(name, [bare(u) for u in plain[i + 1 :]]):
                hit = find_command(source, MAX_DEPTH, True)
                if hit:
                    return hit
            return runner_fragment(name, segment)
        if name in CODE_HOSTS:
            return code_arguments(name, plain[i + 1 :])
        if name in SUBCOMMAND_OPTIONS:
            opts = SUBCOMMAND_OPTIONS[name]
            j = i + 1
            while j < len(plain) and plain[j].startswith("-"):
                j += 2 if plain[j] in opts else 1
            return quoted_executable(" ".join(plain[j:])) if j < len(plain) else None
        return None
    return None


def split_code(text):
    separators = SEPARATORS - {"(", ")"}
    pieces = split_unquoted(text, separators)
    if not CALL_SHAPE.search(text):
        return pieces
    if text.replace('"', "").replace("'", "") != text:
        pieces += [(seg, None) for seg, quot in split_unquoted(text.replace('"', " ").replace("'", " "), separators)]
    return pieces


def code_arguments(name, args):
    """코드 호스트가 옵션 뒤 낱말을 코드로 받으면 그 글을 본다.

    글자 그대로는 글이다(print("lldb")). 호출·실행 이름 바로 뒤(괄호·따옴표·괄호열기)에 오는 이름만 본다.
    따옴표가 풀려 lldb 가 따로 남은 경우는 code_debugger 가 같은 규칙으로 본다.
    """
    joined = " ".join(args)
    squashed = re.sub(r"\s*([.,()\[\]]|\"|')\s*", r"\1", joined)
    if squashed != joined and code_debugger(squashed, False):
        # 따옴표로 갈린 이름(require(child_process).spawn(lldb))은 원래 글자 모양으로 이어 다시 본다.
        return code_debugger(squashed, False)
    if name == "osascript":
        osa = re.findall(r"[\s\"'](?:[^\"'\s]*/)?(lldb|lldb-server|debugserver)[\"'\s;]?", joined)
        if osa:
            return osa[0]
    calls = tuple(c.rstrip("(") for c in EXEC_CALLS) + EXEC_NAMES
    for m in re.finditer(r"(?:^|[^A-Za-z0-9_$-])([A-Za-z_][A-Za-z0-9_]*(?:[.:][A-Za-z_][A-Za-z0-9_]*)*)", joined):
        if m.group(1).replace(":", ".").rsplit(".", 1)[-1] not in calls:
            continue
        after = joined[m.end() :].lstrip(" '")
        if after[:1] not in ("(", "\"", "'", "[", "{") and not after.startswith("("):
            continue
        after = after.lstrip(" \"'([{,?").replace("\n", " ")
        target = os.path.basename(re.split(r"[\"'(),\[\]\s]", after)[0])
        if target in DEBUGGERS and os.path.basename(target) not in calls:
            return target
    return None


def code_has_call(queue):
    joined = " ".join(queue)
    return (
        invokes_program(joined)
        or any(t.rstrip("(]}").endswith(EXEC_CALLS) for t in queue)
        or any(t.rstrip("(]})").rsplit(".", 1)[-1] in EXEC_NAMES for t in queue)
    )


def embedded_code(head, queue):
    code_at = [j for j, t in enumerate(queue) if j and SUBSTITUTION in t] or [1]
    tail = queue[code_at[0] :]
    hit = code_arguments(head, [bare(u) for u in tail])
    if hit:
        return hit
    if not any(code_flag(bare(t)) or sh_flag(bare(t)) for t in tail[:1]):
        return None
    return code_debugger(" ".join(bare(u) for u in tail), True)


def code_option_text(queue):
    for k, t in enumerate(queue):
        flag = bare(t)
        if not k or not (sh_flag(flag) or flag in CODE_OPTIONS or flag.startswith(tuple(CODE_OPTIONS))):
            continue
        if flag in CODE_OPTIONS:
            return " ".join(bare(u) for u in queue[k + 1 :])
        for opt in CODE_OPTIONS:
            if flag.startswith(opt) and len(flag) > len(opt):
                return flag[len(opt) :]
    return ""


def launches(segment, depth=0, quote=None, outer=False, tail=False):
    """이 조각이 디버거를 띄우면 그 이름, 아니면 None. outer 면 사용자가 쓴 명령 그 자체의 조각이다."""
    queue = list(words(segment, quote, True))
    if tail and any(SUBSTITUTION in words(t, quote, True) for t in queue):
        return None

    ragged = bool(quote) or any(SUBSTITUTION in t for t in queue)
    # 앞 조각(치환 자리)에서 말이 끊긴 꼬리면 이 조각의 첫 낱말은 앞 명령의 인자다(글 'Bun.spawn…' · 옵션 값).
    article = bool(queue and queue[0] == SUBSTITUTION)
    if article and segment.lstrip()[:1] in ("'", '"') and code_arguments("", [segment]):
        return None
    while queue:
        if not queue[0]:
            queue = queue[1:]
            continue
        if queue[0] in RUN_SUBCOMMANDS and os.path.basename(bare(queue[0])) not in WRAPPERS:
            queue = [t for t in queue[1:] if t]
            continue
        if queue[0] in SHELL_KEYWORDS:
            queue = [t for t in queue[1:] if t]
            continue
        head = os.path.basename(bare(queue[0]))
        if head in CODE_HOSTS or head in SHELLS or head in RUNNERS or head in SUBCOMMAND_OPTIONS or head in WRAPPERS:
            queue = [t for t in queue if t != SUBSTITUTION]
            if not queue:
                return None
        if (head in CODE_TOOLS or head in AWK_LIKE) and not article:
            if head in AWK_LIKE:
                hit = awk_quoted(segment)
                if hit:
                    return hit
            code = code_option_text(queue)
            hit = code_arguments("", [code]) if code else None
            if hit:
                return hit
            if any(code_flag(bare(t)) or sh_flag(bare(t)) or bare(t) == "-c" for t in queue[1:2]):
                hit = find_command(" ".join(bare(u) for u in queue[1:]), depth + 1, True)
                if hit:
                    return hit
            head = os.path.basename(bare(queue[0]))
        if head not in SHELLS and any(SUBSTITUTION in t for t in queue):
            embedded = embedded_shell(queue)
            if embedded:
                return embedded
        if head in SHELLS and any(sh_flag(bare(t)) for t in queue[1:]):
            hit = shell_code_check(queue, depth)
            if hit:
                return hit
            queue = skip_past_code(queue[1:])
            continue
        if queue[0] == SUBSTITUTION:
            ragged = True
            queue = [t for t in queue[1:] if t]
            continue
        if head in RUNNERS:
            for source in runner_sources(head, queue[1:]):
                hit = find_command(source, depth + 1, True)
                if hit:
                    return hit
            return runner_fragment(head, segment)
        if head in CODE_HOSTS and (outer or code_has_call(queue) or any((code_flag(bare(t)) or sh_flag(bare(t))) and code_option_text(queue) for t in queue[1:2])):
            hit = embedded_code(head, queue)
            if hit:
                return hit
        if ASSIGNMENT.match(queue[0]):
            if queue[0].startswith("BUN_DEBUGGER="):
                return "BUN_DEBUGGER (테스트가 lldb-server 를 띄운다)"
            queue = queue[1:]
        elif head in SUBCOMMAND_OPTIONS:
            queue = executed_words(queue[1:], SUBCOMMAND_OPTIONS[head])
        elif head == "timeout":
            queue = executed_words(queue[1:], TIMEOUT_OPTIONS)
            queue = queue[1:]
        elif head in ARG_TAKING:
            queue = executed_words(queue[1:], ARG_TAKING[head])
        elif head in MEASURE_ONLY:
            if head == "command" and queue[1:2] and queue[1] in ("-v", "-V"):
                return None
            queue = executed_words(queue[1:], None)
        elif head in WRAPPERS:
            queue = queue[1:]
        else:
            break
    if not queue:
        return None
    name = os.path.basename(bare(queue[0]))
    if name in DEBUGGERS:
        return name
    if name == "find" and "-exec" in queue:
        i = queue.index("-exec")
        inner = []
        for tok in queue[i + 1 :]:
            if tok in (";", "+", "\\;"):
                break
            inner.append(tok)
        if inner:
            hit = launches(" ".join(shlex.quote(t) for t in inner), depth + 1)
            if hit:
                return hit
    if depth >= MAX_DEPTH:
        return None
    args = [bare(a) for a in queue[1:]]
    host = name if name in CODE_HOSTS else name.split(".")[0]
    sources = code_sources(host, args)
    if name in AWK_LIKE:
        sources = [s for s in sources if any(r in s for r in AWK_RUNS)]
    for source in sources:
        hit = find_command(source, depth + 1, True)
        if hit:
            return hit
    if len(queue) > 2 and sh_flag(bare(queue[0])):
        hit = find_command(" ".join(bare(t) for t in queue[1:]), depth + 1, True)
        if hit:
            return hit
    if ragged:
        return quoted_executable(segment)
    return None


def awk_quoted(segment):
    for a, b in re.findall("'([^']*)'|\"([^\"]*)\"", segment):
        body = a or b
        if any(r in body for r in AWK_RUNS) and code_debugger(body, True):
            return code_debugger(body, True)
    return None


def code_debugger(text, quote=False):
    """이 글에서 실행 이름으로 부르는 디버거. quote 면 따옴표 이름("lldb")도 본다.

    글자 그대로는 글이다(print("lldb")). 호출·실행 이름 바로 뒤(괄호·따옴표·괄호열기)에 온 낱말만 본다.
    문법 낱말(if·return·echo …)은 실행 이름이 아니고, 자기 이름이 실행 이름인 낱말(exec)은 디버거가 될 수 없다.
    """
    calls = tuple(c.rstrip("(") for c in EXEC_CALLS) + EXEC_NAMES
    for m in re.finditer(r"(?:^|[^A-Za-z0-9_$-])([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)", text):
        call = m.group(1).rsplit(".", 1)[-1]
        if call not in calls or call in SYNTAX_WORDS:
            continue
        after = text[m.end() :].lstrip(" '")
        if after[:1] not in ("(", "[", "{"):
            continue
        after = after.lstrip(" \"'([{,?").replace("\n", " ")
        target = os.path.basename(re.split(r"[\"'(),\[\]\s]", after)[0])
        if target in DEBUGGERS and target not in calls:
            return target
    if quote:
        for name in EXEC_NAMES:
            hit = re.search(ARG_HEAD % name, text)
            if hit and os.path.basename(hit.group(2)) in DEBUGGERS:
                return os.path.basename(hit.group(2))
        named = re.search(r"[A-Za-z_][A-Za-z0-9_]*\s*:\s*[\"'[](?:[\"'/]*)([A-Za-z0-9_./-]+)", text)
        if named and os.path.basename(named.group(1)) in DEBUGGERS:
            return os.path.basename(named.group(1))
    return None


def unescaped(src):
    if len(src) >= 2 and src[0] == src[-1] and src[0] in "'\"":
        return src
    return src.replace(chr(92) + chr(34), chr(34)).replace(chr(92) + chr(39), chr(39))


def find_command(cmd, depth=0, code=False):
    if not cmd.strip():
        return None
    if ENV_DEBUG.search(cmd):
        return "BUN_DEBUGGER (테스트가 lldb-server 를 띄운다)"
    if code:
        cmd = unescaped(cmd)
        close = cmd.find(cmd[0], 1)
        lead = cmd[1:close] if close > 0 else ""
        if lead and lead.isalnum():
            inner = launches(lead + " " + cmd[close + 1 :], depth, None, depth == 0)
            if inner:
                return inner
    cmd, heredoc_bodies = strip_heredocs(cmd)
    heredoc_shell = any(os.path.basename(bare(t)) in SHELLS for t in words(cmd))
    heredoc_code = code or any(os.path.basename(bare(t)) in CODE_HOSTS for t in words(cmd))
    for body in heredoc_bodies:
        if heredoc_shell:
            hit = find_command(body, depth + 1)
        else:
            hit = code_debugger(body, True) if heredoc_code else None
        if hit:
            return hit
    pieces = split_code(cmd) if code else split_unquoted(cmd)
    all_pieces = pieces
    for k, (seg, quote) in enumerate(pieces):
        if quote is None and pieces[k - 1][1] is None and SUBSTITUTION in pieces[k - 1][0] and seg.lstrip()[:1] == SUBSTITUTION:
            continue
        if quote is None and k and any(q is not None and SUBSTITUTION in s for s, q in pieces[:k]) and seg.lstrip()[:1] == SUBSTITUTION:
            continue
        if k and SUBSTITUTION + chr(32) not in all_pieces[k - 1][0] and seg.lstrip()[:1] == SUBSTITUTION:
            continue
        hit = launches(seg, depth, quote, depth == 0, SUBSTITUTION + chr(32) in (all_pieces[k - 1][0] if k else ""))
        if hit:
            return hit
        body = seg.lstrip()
        if body.startswith("{"):
            # { 그룹은 중괄호를 떼고 안쪽을 다시 나눠 조각마다 본다({ ls; lldb ./a; } 는 lldb 가 실행, { grep lldb log; } 는 글).
            hit = find_command(body.strip("{} "), depth, code)
            if hit:
                return hit
            # 대괄호 없는 한 조각({cmd:["lldb"]})만 객체 이름 자리로 따져 본다.
            if ";" not in body and "|" not in body and "&" not in body:
                hit = code_debugger(seg, True)
                if hit:
                    return hit
    return None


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
    # 훅은 0(통과)·2(거부)만 약속한다. 게이트 자신이 터지면 막는 쪽(2)으로 끝낸다.
    try:
        return decide(sys.stdin.read())
    except Exception as exc:
        sys.stderr.write(f"DEBUGGER_GATE 오류: {type(exc).__name__}: {exc}\n게이트가 명령을 확인하지 못했으므로 막는다.\n")
        return 2


def decide(raw):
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
