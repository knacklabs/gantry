"""CI reuses a completed ancestor workflow result across close-record commits."""
import ast
import json
import os
import re
import shlex
import shutil
import subprocess
import sys
import tomllib
from pathlib import Path
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen


"""The docs-only rule, also copied into the self-contained client CI script."""
import ast
import posixpath
import re
import shutil
import subprocess
from pathlib import Path

PATH_LITERALS = r'''(["'`])((?:\\.|(?!\1)[^\\\r\n])*)\1'''


def required_tests(top: Path) -> list[str]:
    """The repository-owned pytest list is shared by selection and CI's docs rule."""
    listing = top / ".forge" / "always-tests.txt"
    return [line.strip() for line in listing.read_text("utf-8").splitlines() if line.strip()] if listing.is_file() else []


def names_plan_test(proof: str) -> bool:
    """Keep the test job when a plan note names a test. Forge checks the proof itself."""
    entries = re.findall(r"^[ \t]*(?:-[ \t]*)?note[ \t]+\d+[ \t]*:(.*)$", proof, re.I | re.M)
    return any(entry.strip() and not entry.lstrip().lower().startswith("check:") for entry in entries)


def reads_file_relative(source: str, paths: set[str], added: set[str] = frozenset()) -> bool:
    """Match literals in file-relative paths, not unrelated content assertions. A test that
    scans a folder tree recursively also reads a file `added` anywhere inside it."""
    if not paths or not re.search(r"\b__file__\b", source):
        return False
    try:
        tree = ast.parse(source)
    except SyntaxError:
        # Embedded Python and newer syntax still get the conservative check.
        basenames = {posixpath.basename(path) for path in paths}
        return any(posixpath.basename(literal[2].replace("\\", "/")) in basenames
                   for literal in re.finditer(PATH_LITERALS, source))
    roots = {"__file__": []}

    def components(node: ast.AST) -> list[str]:
        if isinstance(node, ast.Name):
            return roots.get(node.id, [])
        if isinstance(node, ast.Constant) and isinstance(node.value, str):
            return [node.value.replace("\\", "/")]
        return [part for child in ast.iter_child_nodes(node) for part in components(child)]

    def rooted(node: ast.AST) -> bool:
        if isinstance(node, ast.Name):
            return node.id in roots
        if isinstance(node, (ast.Attribute, ast.Subscript)):
            return rooted(node.value)
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Div, ast.Add)):
            return rooted(node.left) or rooted(node.right)
        if isinstance(node, ast.Call):
            name = getattr(node.func, "id", getattr(node.func, "attr", ""))
            return name in {"Path", "join", "dirname", "abspath", "realpath", "normpath",
                            "resolve", "absolute", "joinpath", "with_name", "with_suffix"} and (
                rooted(node.func) or any(rooted(arg) for arg in node.args))
        return False

    assignments = [node for node in ast.walk(tree) if isinstance(node, (ast.Assign, ast.AnnAssign))]
    while True:
        before = len(roots)
        for node in assignments:
            if rooted(node.value):
                targets = node.targets if isinstance(node, ast.Assign) else [node.target]
                for target in targets:
                    if isinstance(target, ast.Name) and target.id not in roots:
                        roots[target.id] = components(node.value)
        if len(roots) == before:
            break
    def suffix_of(node: ast.AST) -> str:
        parts = components(node)
        return posixpath.normpath("/" + posixpath.join(*parts)).lstrip("/") if parts else ""

    folders, deep = set(), set()  # Folders the test lists itself; `deep` ones it scans recursively.
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            name = getattr(node.func, "id", getattr(node.func, "attr", ""))
            listed = [node.func.value] if name in {"iterdir", "glob", "rglob"} \
                and isinstance(node.func, ast.Attribute) else []
            listed += node.args[:1] if name in {"listdir", "scandir", "walk", "iglob", "glob"} else []
            pattern = any(isinstance(arg, ast.Constant) and "**" in str(arg.value) for arg in node.args)
            for item in listed:
                if rooted(item) and (suffix := suffix_of(item)):
                    # A glob(path/**/x) argument names its folder before the `**`.
                    folder, star, _ = suffix.partition("/**")
                    folders.add(folder)
                    if name in {"rglob", "walk"} or pattern or star:
                        deep.add(folder)
    for node in ast.walk(tree):
        if isinstance(node, (ast.BinOp, ast.Call)) and rooted(node):
            suffix = suffix_of(node)
            if suffix and any(path == suffix or path.endswith("/" + suffix) for path in paths):
                return True
    return any(("/" + posixpath.dirname(path)).endswith("/" + folder)
               or (folder in deep and ("/" + path).find("/" + folder + "/") >= 0 and path in added)
               for folder in folders for path in paths | added)


def test_readers(files: list[Path], picked: set[Path], root=None) -> set[Path]:
    """Keep every text reference, including plugin strings and scoped conftest users. With a
    `root` function, a name counts only in files under the folder it gives for the file that has
    it; without one, a name counts in every file."""
    texts = {path: path.read_text("utf-8-sig") for path in files}
    while True:
        names = {(path.stem, root(path) if root else None) for path in picked}
        fixtures = [path.parent for path in picked if path.name == "conftest.py"]
        expanded = picked | {path for path, text in texts.items()
                             if any(name in text for name, folder in names
                                    if folder is None or path.is_relative_to(folder))
                             or any(path.is_relative_to(folder) for folder in fixtures)}
        if expanded == picked:
            return picked
        picked = expanded


def only_docs(top: Path, base: str, excludes: list[str], *, allow_settings: bool = False,
              head: str = "HEAD", allow_required: bool = False) -> bool:
    """Generated files and inputs read by code always need the full checks."""
    if not allow_required and required_tests(top):
        return False
    def git(*args: str, input: str | None = None) -> str:
        return subprocess.run([shutil.which("git") or "git", *args], cwd=top, input=input,
                              check=True, capture_output=True, text=True,
                              encoding="utf-8").stdout

    diff = ("diff", "--name-only", "-z", "--no-renames", f"{base}...{head}")
    remaining = git(*diff, "--", ".", *excludes).strip("\0")
    if remaining and not (allow_settings and remaining == "forge.toml"):
        return False
    paths = git(*diff)
    if paths:
        attributes = git("check-attr", "-z", "--stdin", "linguist-generated", input=paths)
        values = attributes.strip("\0").split("\0")[2::3]
        if any(value.lower() not in {"unspecified", "unset", "false"} for value in values):
            return False
        tests = [":(glob)**/test*/**", ":(glob)**/*.test.*", ":(glob)**/*.spec.*",
                 ":(glob)**/test_*.py", ":(glob)**/*_test.py",
                 ":(glob)**/__tests__/**", ":(glob)**/conftest.py"]
        if git(*diff, "--", *tests):
            return False
        # Check both sides: deleting an input still needs its consumer's tests.
        changed = paths.strip("\0").split("\0")
        patterns = sorted({posixpath.basename(path) for path in changed})
        found = subprocess.run([shutil.which("git") or "git", "grep", "-I", "-l", "-z", "-F",
                                *[arg for name in patterns for arg in ("-e", name)],
                                base, head, "--", ".", *excludes,
                                ":(exclude,glob)**/.gitattributes"], cwd=top, capture_output=True,
                                text=True, encoding="utf-8")
        if found.returncode not in (0, 1):
            return False
        targets = {posixpath.normpath(posixpath.join(top.as_posix(), path)) for path in changed}
        quoted = r'''(?:'[^'\r\n]*'|"[^"\r\n]*"|`[^`\r\n]*`)'''
        joined = re.compile(rf"\b(?:Path|join)\(\s*(?:__dirname\s*,\s*)?{quoted}"
                            rf"(?:\s*,\s*{quoted})*\s*\)(?:\s*/\s*{quoted})*")
        added = set(git(*diff, "--diff-filter=A").strip("\0").split("\0"))
        scanners = subprocess.run([shutil.which("git") or "git", "grep", "-I", "-l", "-z", "-E",
                                   r"rglob|walk\(|\*\*", head, "--", "*.py", *excludes],
                                  cwd=top, capture_output=True, text=True, encoding="utf-8")
        if scanners.returncode not in (0, 1):
            return False
        for scanner in filter(None, scanners.stdout.split("\0")):
            # A test that scans a folder tree reads every changed file inside it.
            if reads_file_relative(git("show", scanner), set(changed), added):
                return False
        for consumer in filter(None, found.stdout.split("\0")):
            folder = posixpath.dirname(consumer.partition(":")[2])
            roots = ("", top.as_posix(), posixpath.join(top.as_posix(), folder))
            source = git("show", consumer)
            # File-relative expressions cannot always be resolved from literals alone.
            # Prefer extra tests when a quoted basename could read the changed input.
            if reads_file_relative(source, set(changed)):
                return False
            # A basename finds candidates, not consumers: resolve whole path literals.
            # Fold literal path joins so their components cannot match unrelated root files.
            source = joined.sub(lambda call: repr(posixpath.join(*(
                value[2] for value in re.finditer(PATH_LITERALS, call[0])))), source)
            for literal in re.finditer(PATH_LITERALS, source):
                name = literal[2].replace("\\", "/")
                if any(posixpath.normpath(posixpath.join(root, name)) in targets for root in roots):
                    return False
    return True


PYTEST_PICKER = r"(?:uv run(?: --frozen| --python [\d.]+)* )?forge test --pytest \{base\}"


def run(*args: str) -> str:
    # Resolve PATH first, including the .cmd shims used on Windows.
    return subprocess.run([shutil.which(args[0]) or args[0], *args[1:]], check=True,
                          capture_output=True, text=True).stdout.strip()


def api(path: str, body: dict | None = None) -> dict:
    """One GitHub API call without gh: a GET, or a POST with a body. The token is read here,
    so it is never in a command line."""
    request = Request(f"{os.environ.get('GITHUB_API_URL', 'https://api.github.com')}/{path}",
                      data=json.dumps(body).encode() if body else None,
                      headers={"Authorization": f"Bearer {os.environ['GH_TOKEN']}",
                               "Accept": "application/vnd.github+json",
                               "Content-Type": "application/json"})
    with urlopen(request, timeout=60) as response:
        return json.load(response)


def api_runs(endpoint: str, branch: str) -> list[dict]:
    """Read one bounded page of this branch's workflow history without gh."""
    query = urlencode({"branch": branch, "per_page": 30})
    return api(f"{endpoint}?{query}")["workflow_runs"]


def set_status(context: str, state: str, job_name: str) -> None:
    """The workflow's status step on a runner without gh: link the commit status to the job."""
    repo, run_id = os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_RUN_ID"]
    jobs = api(f"repos/{repo}/actions/runs/{run_id}/jobs")["jobs"]
    api(f"repos/{repo}/statuses/{os.environ['HEAD_SHA']}",
        {"context": context, "state": state,
         "target_url": next(job["html_url"] for job in jobs if job["name"] == job_name)})


def javascript_tests(changed: list[str]) -> bool:
    """Recognise test paths without loading pull-request code in the selector."""
    return bool(changed) and all(
        re.search(r"\.(?:test|spec)\.[jt]sx?$", name)
        or "__tests__" in Path(name).parts and Path(name).suffix in {".js", ".jsx", ".ts", ".tsx"}
        for name in changed)


def test_files(top: Path, base: str, excludes: list[str], *, head: str = "HEAD") -> bool:
    """Narrow CI for runnable JavaScript tests or independent Python test files."""
    paths = subprocess.run([shutil.which("git") or "git", "diff", "--name-only", "-z",
                            "--no-renames", f"{base}...{head}", "--", ".", *excludes],
                           cwd=top, check=True, capture_output=True, text=True).stdout
    changed = list(filter(None, paths.split("\0")))
    if javascript_tests(changed):
        return True
    if not changed or any(not (Path(name).name.startswith("test_") or name.endswith("_test.py"))
                          or not name.endswith(".py") or not (top / name).is_file()
                          for name in changed):
        return False
    tests = [top / name for name in run("git", "ls-files", "-z").split("\0")
             if name.endswith(".py") and (Path(name).name.startswith("test_")
                                          or name.endswith("_test.py")
                                          or Path(name).name == "conftest.py")
             and (top / name).is_file()]
    changed_tests = {top / name for name in changed}
    if any(test_readers(tests, {path}) != {path} for path in changed_tests):
        return False
    # Invalid Python must keep the full test run.
    for name in changed:
        ast.parse((top / name).read_text("utf-8-sig"))
    return True


def shared_input(name: str) -> bool:
    path = Path(name)
    return (
        "templates" in path.parts[:-1]
        or name in {".github/workflows/forge.yml", ".forge/always-tests.txt"}
        or path.name in {
            "forge.toml", "conftest.py", "package.json", "pyproject.toml", "Pipfile",
            "pnpm-workspace.yaml", "nx.json", "turbo.json",
            "pnpm-lock.yaml", "package-lock.json", "npm-shrinkwrap.json", "yarn.lock",
            "bun.lock", "bun.lockb", "uv.lock", "poetry.lock", "Pipfile.lock",
            "pytest.ini", "setup.cfg", "tox.ini",
            ".gitignore", ".dockerignore", ".ignore", ".npmignore", ".eslintignore", ".prettierignore",
        }
        or bool(re.fullmatch(
            r"requirements.*\.txt|tsconfig.*\.json|"
            r"(?:vite|vitest|playwright|jest|cypress|webpack|rollup|rspack|babel)\.config\.(?:[cm]?[jt]s|json)",
            path.name))
    )


def small_change(base: str, excludes: list[str], tests_only: bool) -> bool:
    """Count selected tests, keeping shared build and selection inputs on all groups."""
    diff = ("git", "diff", "--name-only", "-z", "--no-renames", f"{base}...HEAD")
    changed = run(*diff).split("\0")
    own_tests = list(filter(None, run(*diff, "--", ".", *excludes).split("\0")))
    js_only = tests_only and javascript_tests(own_tests)
    for name in filter(None, changed):
        if js_only and name.startswith((".factory/", "plans/")):
            continue
        if name.startswith((".github/workflows/", ".forge/")) or shared_input(name):
            return False
    if js_only:
        cfg = tomllib.loads(Path("forge.toml").read_text("utf-8"))
        words = shlex.split(cfg.get("fast_test", ""))
        # A name filter does not promise to run the changed files' tests.
        if any(word.startswith(("--testNamePattern", "--grep", "-t", "-g")) for word in words):
            return False
        return any(runner in words and action in words and (
            f"{flag}={{base}}" in words
            or any(words[i:i + 2] == [flag, "{base}"] for i in range(len(words))))
            for runner, action, flag in (("vitest", "run", "--changed"),
                                         ("playwright", "test", "--only-changed")))
    try:
        from forge import repo
        from forge.fasttest import always_tests, pytest_options, related
        from forge.quicktest import test_parts

        cfg = tomllib.loads(Path("forge.toml").read_text("utf-8"))
        # Direct fast commands and mixed runners do more work than related() counts.
        if cfg.get("fast_test") and not re.fullmatch(PYTEST_PICKER, cfg["fast_test"].strip()):
            return False
        parts = test_parts(Path.cwd(), cfg["test"])
        if len(parts) != 1 or parts[0][0] != "python" or not repo.pytest_split(Path.cwd(), cfg["test"]):
            return False
        words = shlex.split(cfg["test"])
        runner = next(i for i, word in enumerate(words) if Path(word).name in {"pytest", "pytest.exe"})
        if pytest_options(words).strip():
            return False
        # Only explicit suite roots with understood options supply a safe count.
        # Unknown options, including the command's own sharding, keep all groups.
        roots, arguments = [], iter(words[runner + 1:])
        for word in arguments:
            if word == "-n":
                next(arguments)
            elif word == "-o":
                if not next(arguments).startswith("faulthandler_timeout="):
                    return False
            elif re.fullmatch(r"--timeout=\d+|--timeout-method=(?:thread|signal)", word):
                continue
            elif word in {"-q", "-v", "-x", "--disable-warnings", "--strict-markers", "--strict-config"}:
                continue
            elif not word.startswith("-") and Path(word.split("::", 1)[0]).exists():
                roots.append(Path(word.split("::", 1)[0]))
            else:
                return False
        if not roots:
            return False
        if tests_only:
            return True
        picked, tests, shared, _ = related(base)
        suite = {name for name in tests if any(Path(name) == root or Path(name).is_relative_to(root)
                                             for root in roots)}
        always = {name.split("::", 1)[0] for name in always_tests(Path.cwd(), cfg)}
        selected = set(picked) & suite | always
        return not shared and bool(suite) and len(selected) * 4 < len(suite | always)
    except (ImportError, subprocess.CalledProcessError, ValueError, KeyError, OSError, StopIteration):
        # The lightweight select job may not have Forge's dependencies installed.
        return False


def effective_proof(base: str | None, head: str) -> str:
    """The newest Proof list after base, using close's record-only commit rule."""
    revision = f"{base}..{head}" if base else head
    commits = run("git", "rev-list", "--no-merges", revision).splitlines()
    if not commits:
        return ""
    records = subprocess.run(
        [shutil.which("git") or "git", "log", "--no-walk",
         "--format=%x00%x00%H%x00m%B", "--name-only", "-z", *commits],
        check=True, capture_output=True, text=True).stdout
    history = {}
    for record in records.split("\0\0"):
        if not record:
            continue
        sha, message, *paths = record.lstrip("\0").split("\0", 2)
        files = [path for path in (paths[0].removeprefix("\n").split("\0") if paths else [])
                 if path]
        history[sha] = (message.removeprefix("m"), files)
    for commit in commits:
        message, files = history[commit]
        if files and all(path.startswith((".factory/", "plans/")) for path in files):
            continue
        found = re.search(r"^Proof list\b[^\n]*?:.*", message, re.M | re.S)
        if found:
            return found[0].strip()
    return ""


def reuse() -> str:
    if int(os.environ.get("GITHUB_RUN_ATTEMPT", "1")) > 1:
        return ""
    if (os.environ.get("GITHUB_EVENT_NAME") == "pull_request"
            and os.environ.get("PR_REUSE") in {"true", "false"}):
        return (os.environ.get("PR_PARENT_CONCLUSION", "")
                if os.environ["PR_REUSE"] == "true" else "")
    branch = (os.environ.get("GITHUB_HEAD_REF") or os.environ.get("GITHUB_REF_NAME")
              or run("git", "branch", "--show-current"))
    if not branch:
        return ""
    head = os.environ["HEAD_SHA"]
    base = os.environ.get("BASE_SHA")
    workflow = os.environ["GITHUB_WORKFLOW_REF"].split("@", 1)[0].rsplit("/", 1)[1]
    endpoint = f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/workflows/{quote(workflow)}/runs"
    if not shutil.which("gh"):
        runs = api_runs(endpoint, branch)
    else:
        runs = [json.loads(line) for line in run("gh", "api", "--jq", ".workflow_runs[]",
                                                 endpoint, "--method", "GET", "--raw-field",
                                                 f"branch={branch}", "--raw-field",
                                                 "per_page=30").splitlines()]
    # Target-event runs check the PR but skip tests, so their success proves nothing.
    matching = [r for r in runs if r.get("head_sha") != head
                and (r.get("event") == "push" or r.get("event") == "pull_request"
                     and base and any(pr.get("base", {}).get("sha") == base
                                      and pr.get("head", {}).get("sha") == r.get("head_sha")
                                      for pr in r.get("pull_requests", [])))]
    current_proof = effective_proof(base, head)
    same_code_heads, inspected = set(), set()
    for result in matching:
        candidate = result.get("head_sha")
        if not candidate or candidate in inspected:
            continue
        inspected.add(candidate)
        try:
            run("git", "merge-base", "--is-ancestor", candidate, head)
            if base:
                run("git", "merge-base", "--is-ancestor", base, candidate)
        except subprocess.CalledProcessError:
            continue
        paths = run("git", "diff", "--name-only", "--no-renames", candidate, head).splitlines()
        if (all(path.startswith((".factory/", "plans/spotted/")) for path in paths)
                and effective_proof(base, candidate) == current_proof):
            same_code_heads.add(candidate)
    same_code = [result for result in matching if result.get("head_sha") in same_code_heads]
    # GitHub returns a run ID's latest attempt and conclusion. An active retry means the
    # previous completed result is not safe to reuse yet.
    if any(result.get("status") != "completed" for result in same_code):
        return ""
    finished = [result for result in same_code if result.get("conclusion")]
    latest = max(finished,
                 key=lambda result: (result.get("updated_at") or result.get("run_started_at") or "",
                                     int(result.get("run_attempt") or 1),
                                     int(result.get("id") or 0)),
                 default={})
    if not latest:
        return ""
    conclusion = latest["conclusion"]
    return conclusion if conclusion in {"success", "failure"} else ""


if sys.argv[1:2] == ["status"]:
    set_status(*sys.argv[2:5])
    sys.exit()

docs_only = False
docs_tests = False
plan_tests = False
one_group = False
shared_inputs = False
records_only = "--records-only" in sys.argv[1:]
parent_conclusion = ""
failed_parent = False
try:
    if (not records_only and os.environ.get("GITHUB_EVENT_NAME") == "pull_request"
            and os.environ.get("BASE_SHA")):
        revision = f"{os.environ['BASE_SHA']}...{os.environ['HEAD_SHA']}"
        changed = run("git", "diff", "--name-only", "-z", "--no-renames", revision)
        shared_inputs = any(shared_input(name) for name in filter(None, changed.split("\0")))
    # Sync copies close's classifier and supplies its Git path exclusions.
    if (not records_only and not shared_inputs and os.environ.get("BASE_SHA")
            and os.environ.get("DOCS_ONLY_EXCLUDES")):
        # Local test selection includes incoming merges. CI covers main separately.
        # Ask about the pull request's own branch, not Actions' merge result.
        merged = run("git", "rev-list", "--merges",
                     f"{os.environ['BASE_SHA']}..{os.environ['HEAD_SHA']}")
        tests_only = test_files(Path.cwd(), os.environ["BASE_SHA"],
                                json.loads(os.environ["DOCS_ONLY_EXCLUDES"]))
        one_group = small_change(os.environ["BASE_SHA"],
                                 json.loads(os.environ["DOCS_ONLY_EXCLUDES"]), tests_only)
        documentation = only_docs(Path.cwd(), os.environ["BASE_SHA"],
                                   json.loads(os.environ["DOCS_ONLY_EXCLUDES"]), allow_required=True)
        plan_tests = documentation and names_plan_test(effective_proof(
            os.environ["BASE_SHA"], os.environ["HEAD_SHA"]))
        docs_only = documentation and not plan_tests
        if plan_tests:
            one_group = True
        elif docs_only and required_tests(Path.cwd()):
            docs_tests = True
            docs_only = False
            one_group = True
        cfg = tomllib.loads(Path("forge.toml").read_text("utf-8"))
        place = cfg.get("test_place", "ci" if any(
            check != "forge-pr-check" for check in cfg.get("checks", [])) else "local")
        if merged and place == "local":
            one_group = plan_tests
        if cfg.get("test_select") == "small":
            fast = cfg.get("fast_test", "").strip()
            if not fast or re.fullmatch(PYTEST_PICKER, fast):
                try:
                    from forge.fasttest import short_pytest_selection
                    from forge.quicktest import test_parts

                    parts = test_parts(Path.cwd(), cfg["test"])
                    if any(kind == "python" for kind, _, _ in parts):
                        one_group = False
                        if (len(parts) == 1 and not re.search(r"[;|]", cfg["test"])
                                and not (merged and place == "local")
                                and not (plan_tests and fast)):
                            one_group = short_pytest_selection(os.environ["BASE_SHA"], cfg)
                except (ImportError, subprocess.CalledProcessError, ValueError, OSError):
                    one_group = False  # Unavailable estimates keep the normal groups.
        if one_group and cfg.get("repo") == "forge-source":
            # Forge's grouped run selects by the release test map, which one group never reads.
            one_group = not any(re.fullmatch(r"src/forge/.*\.py", name) for name in run(
                "git", "diff", "--name-only", "--no-renames", f"{os.environ['BASE_SHA']}...HEAD").splitlines())
    # An earlier docs-only run could have skipped the named test.
    parent_conclusion = "" if docs_only or plan_tests else reuse()
    if records_only:
        allowed_event = os.environ.get("GITHUB_EVENT_NAME") in {"push", "pull_request"}
        passed = allowed_event and parent_conclusion == "success"
        failed_parent = allowed_event and parent_conclusion == "failure"
    else:
        failed_parent = parent_conclusion == "failure"
        passed = docs_only or parent_conclusion in {"success", "failure"}
except (subprocess.CalledProcessError, ValueError, KeyError, TypeError, OSError, SyntaxError):
    # Missing history, unreadable records or unavailable GitHub proof runs the full suite.
    parent_conclusion = ""
    passed = False
    failed_parent = False
with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
    output.write(f"{'records_only' if records_only else 'reuse'}={str(passed).lower()}\n")
    output.write(f"parent-conclusion={parent_conclusion}\n")
    if docs_only:
        output.write("docs-only=true\n")
    output.write(f"docs-tests={str(docs_tests).lower()}\n")
    output.write(f"one-group={str(one_group).lower()}\n")
    output.write(f"shared-inputs={str(shared_inputs).lower()}\n")
print("Earlier tests did not pass; only close records changed." if failed_parent else
      "docs only: tests skipped" if docs_only else
      "Earlier tests passed; only close records changed." if passed else "Run the test suite.")
if records_only and failed_parent:
    sys.exit(1)
