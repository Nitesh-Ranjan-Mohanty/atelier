"""Analyzer for Python source, run by Atelier.

Reads [{"path", "text", "test"}] as JSON on stdin and writes, for each file, its findings, metrics
and token hashes as JSON. It parses with the standard library only: it never imports, compiles or
runs the code it reads.
"""
import ast
import io
import json
import re
import sys
import tokenize
import zlib

MAX_COGNITIVE = 15
MAX_PARAMS = 7
MAX_LINES = 100
MAX_NESTING = 4
MAX_FILE_LINES = 1000

TEST_RULES = {
    "identical-conditions", "duplicate-branch", "self-compare", "unreachable-code",
    "py-mutable-default", "py-assert-tuple", "py-is-literal", "py-dict-duplicate-key",
}
SECRETY = re.compile(r"token|secret|passw|key|nonce|salt|session|otp", re.I)
SAFE_NAME = re.compile(r"table|schema|column|collection|ident|^(limit|offset|order|sort)$", re.I)
LOCAL_URL = re.compile(
    r"^http://(localhost|127\.|0\.0\.0\.0|\[::1\]|[^/]*\.(local|test|example|invalid)\b|example\.|www\.w3\.org|schemas\.|purl\.org)",
    re.I,
)
STR_METHODS = {"strip", "lstrip", "rstrip", "replace", "upper", "lower", "split", "join", "format", "encode", "decode", "title", "capitalize", "casefold", "zfill"}
PURE_BUILTINS = {"sorted", "reversed", "len", "sum", "min", "max", "abs", "repr", "str", "int", "float", "list", "tuple", "set", "dict", "any", "all"}
REQUESTS = {"get", "post", "put", "delete", "head", "patch", "request"}
WEAK = {"md5", "sha1"}
RANDOM = {"random", "randint", "choice", "choices", "randrange", "getrandbits", "sample", "shuffle", "uniform"}
FUNCS = (ast.FunctionDef, ast.AsyncFunctionDef)
LOOPS = (ast.For, ast.AsyncFor, ast.While)
MATCH = getattr(ast, "Match", None)
TRY_TYPES = tuple(t for t in (ast.Try, getattr(ast, "TryStar", None)) if t)


def dump(node):
    return ast.dump(node, annotate_fields=False, include_attributes=False)


def dotted(node):
    """a.b.c for a chain of names and attributes, else ''."""
    parts = []
    while isinstance(node, ast.Attribute):
        parts.append(node.attr)
        node = node.value
    if isinstance(node, ast.Name):
        parts.append(node.id)
        return ".".join(reversed(parts))
    return ""


def analyze(item):
    path, text, test = item["path"], item["text"], bool(item.get("test"))
    res = {"path": path, "issues": [], "functions": 0, "cyclomatic": 0, "cognitive": 0, "tl": [], "th": []}
    try:
        tree = ast.parse(text, filename=path)
    except SyntaxError as err:
        res["error"] = "%s:%s: %s" % (path, err.lineno, err.msg)
        return res
    except (ValueError, RecursionError, MemoryError) as err:
        res["error"] = "%s: %s" % (path, err)
        return res

    lines = text.split("\n")
    issues = res["issues"]

    def col_of(lineno, offset):
        # ast offsets are UTF-8 bytes; the window counts characters.
        if lineno - 1 < len(lines):
            return len(lines[lineno - 1].encode("utf-8")[:offset].decode("utf-8", "ignore"))
        return offset

    def add(rule, node, message, start=None, end=None):
        if test and rule not in TEST_RULES:
            return
        line = getattr(node, "lineno", 1)
        col = col_of(line, getattr(node, "col_offset", 0))
        end_col = None
        if getattr(node, "end_lineno", line) == line and getattr(node, "end_col_offset", None) is not None:
            end_col = col_of(line, node.end_col_offset)
        if start is not None:
            line, col = start
            end_col = end
        issue = {"rule": rule, "line": line, "col": col, "message": message}
        if end_col is not None and end_col > col:
            issue["endCol"] = end_col
        issues.append(issue)

    # ---- tokens, docstrings and comments ----
    docstring_lines = set()
    for node in ast.walk(tree):
        if isinstance(node, (ast.Module, ast.ClassDef) + FUNCS) and node.body:
            first = node.body[0]
            if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
                docstring_lines.update(range(first.lineno, (first.end_lineno or first.lineno) + 1))
    comments = []  # (line, col, text, alone)
    try:
        for tok in tokenize.generate_tokens(io.StringIO(text).readline):
            if tok.type == tokenize.COMMENT:
                comments.append((tok.start[0], tok.start[1], tok.string, not lines[tok.start[0] - 1][: tok.start[1]].strip()))
            elif tok.type not in (tokenize.NL, tokenize.ENCODING, tokenize.ENDMARKER) and tok.start[0] not in docstring_lines:
                name = tokenize.tok_name.get(tok.type, "") if tok.type in (tokenize.INDENT, tokenize.DEDENT, tokenize.NEWLINE) else tok.string
                res["tl"].append(tok.start[0])
                res["th"].append(zlib.crc32(name.encode("utf-8", "ignore")) & 0xFFFFFFFF)
    except (tokenize.TokenError, IndentationError, SyntaxError):
        pass

    # ---- the walk ----
    refs = {}      # names read anywhere
    imports = []   # (name, node)
    strings = {}   # literal -> [nodes]
    string_words = set()
    parents = {}
    for parent in ast.walk(tree):
        for child in ast.iter_child_nodes(parent):
            parents[child] = parent

    def has_call(node):
        return any(isinstance(n, ast.Call) for n in ast.walk(node))

    def dynamic_text(node):
        """Text built from something that is not a constant: f-strings, + , % and .format."""
        def safe(n):
            if isinstance(n, ast.Constant):
                return True
            if isinstance(n, ast.Name):
                return bool(SAFE_NAME.search(n.id)) or (n.id.isupper() and len(n.id) > 1)
            if isinstance(n, ast.Attribute):
                return bool(SAFE_NAME.search(n.attr)) or (n.attr.isupper() and len(n.attr) > 1)
            if isinstance(n, ast.Call):
                return isinstance(n.func, ast.Name) and n.func.id in ("int", "float", "len", "str") and False
            return False
        if isinstance(node, ast.JoinedStr):
            return any(isinstance(v, ast.FormattedValue) and not safe(v.value) for v in node.values)
        if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Add, ast.Mod)):
            if isinstance(node.op, ast.Mod):
                return isinstance(node.left, ast.Constant) and isinstance(node.left.value, str)
            return not (safe(node.left) and safe(node.right)) and (isinstance(node.left, ast.Constant) or isinstance(node.right, ast.Constant) or dynamic_text(node.left) or dynamic_text(node.right))
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "format" and isinstance(node.func.value, ast.Constant):
            return not all(safe(a) for a in node.args) or any(not safe(k.value) for k in node.keywords)
        return False

    def jump(stmt):
        return isinstance(stmt, (ast.Return, ast.Raise, ast.Break, ast.Continue))

    def check_block(body):
        for i, stmt in enumerate(body[:-1]):
            if jump(stmt):
                add("unreachable-code", body[i + 1], "This code can never run: the statement above always leaves the block.")
                return

    def visit(node):
        if isinstance(node, ast.Name) and isinstance(node.ctx, ast.Load):
            refs[node.id] = refs.get(node.id, 0) + 1
        elif isinstance(node, ast.Attribute):
            base = node
            while isinstance(base, ast.Attribute):
                base = base.value
            if isinstance(base, ast.Name):
                refs[base.id] = refs.get(base.id, 0) + 1
        for field in ("body", "orelse", "finalbody"):
            block = getattr(node, field, None)
            if isinstance(block, list) and block and isinstance(block[0], ast.stmt):
                check_block(block)

        if isinstance(node, ast.If):
            chained = isinstance(parents.get(node), ast.If) and parents[node].orelse == [node]
            if not chained:
                seen = {}
                cur = node
                while True:
                    key = dump(cur.test)
                    if key in seen:
                        add("identical-conditions", cur.test, "This condition is the same as the one on line %d, so this branch can never run." % seen[key])
                    else:
                        seen[key] = cur.test.lineno
                    if len(cur.orelse) == 1 and isinstance(cur.orelse[0], ast.If):
                        cur = cur.orelse[0]
                    else:
                        break
            if node.orelse and not (len(node.orelse) == 1 and isinstance(node.orelse[0], ast.If)) and [dump(s) for s in node.body] == [dump(s) for s in node.orelse]:
                add("duplicate-branch", node.orelse[0], "Both branches do exactly the same thing.")
            if isinstance(node.test, ast.Constant) and isinstance(node.test.value, bool):
                add("constant-condition", node.test, "The condition is always %s." % node.test.value)
        elif isinstance(node, ast.IfExp):
            parent = parents.get(node)
            nested_inside = isinstance(node.body, ast.IfExp) or isinstance(node.orelse, ast.IfExp)
            if nested_inside and not (isinstance(parent, ast.IfExp) and (parent.body is node or parent.orelse is node)):
                add("nested-ternary", node, "Conditional expressions are nested. Use if / else or a lookup.")
        elif isinstance(node, ast.Compare):
            if len(node.ops) == 1:
                op, right = node.ops[0], node.comparators[0]
                if isinstance(op, (ast.Eq, ast.Lt, ast.Gt, ast.LtE, ast.GtE, ast.Is)) and dump(node.left) == dump(right) and not has_call(node.left) and not isinstance(node.left, ast.Constant):
                    add("self-compare", node, "Both sides of the comparison are the same expression.")
                if isinstance(op, (ast.Is, ast.IsNot)) and isinstance(right, ast.Constant) and isinstance(right.value, (str, bytes, int, float)) and not isinstance(right.value, bool):
                    add("py-is-literal", node, "'is' compares identity, not value, so this is unreliable for a literal. Use == or !=.")
                if isinstance(op, (ast.Eq, ast.NotEq)) and isinstance(right, ast.Constant) and right.value is None:
                    add("py-none-compare", node, "Compare with None using 'is' or 'is not'.")
        elif isinstance(node, ast.ExceptHandler):
            if node.type is None:
                add("py-bare-except", node, "A bare 'except:' also catches KeyboardInterrupt and SystemExit. Name the exceptions.")
            if all(isinstance(s, ast.Pass) or (isinstance(s, ast.Expr) and isinstance(s.value, ast.Constant)) for s in node.body):
                end = getattr(node, "end_lineno", node.lineno)
                if not any(node.lineno <= c[0] <= end for c in comments):
                    add("empty-catch", node, "This except block does nothing, so the error disappears. Handle it or say why it is ignored.")
        elif isinstance(node, ast.Assert):
            if isinstance(node.test, ast.Tuple) and node.test.elts:
                add("py-assert-tuple", node, "assert on a non-empty tuple is always true. Remove the parentheses around the message.")
        elif isinstance(node, ast.Dict):
            seen = set()
            for k in node.keys:
                if isinstance(k, ast.Constant):
                    key = (type(k.value).__name__, k.value)
                    if key in seen:
                        add("py-dict-duplicate-key", k, "The key %r is written twice, so the first value is lost." % (k.value,))
                    seen.add(key)
        elif isinstance(node, ast.Global):
            add("py-global", node, "A global statement hides where state changes. Pass values in and return them.")
        elif isinstance(node, ast.ImportFrom):
            if any(a.name == "*" for a in node.names):
                add("py-star-import", node, "Importing * hides where names come from and can overwrite others.")
        elif isinstance(node, ast.Expr) and isinstance(node.value, ast.Call):
            call = node.value
            if isinstance(call.func, ast.Attribute) and call.func.attr in STR_METHODS and not (isinstance(call.func.value, ast.Name) and call.func.value.id in ("self", "cls")):
                add("ignored-return", node, "The result of %s() is not used, and the call changes nothing." % call.func.attr)
            elif isinstance(call.func, ast.Name) and call.func.id in PURE_BUILTINS:
                add("ignored-return", node, "The result of %s() is not used, and the call changes nothing." % call.func.id)
        elif isinstance(node, ast.Call):
            call_checks(node)
        elif isinstance(node, ast.Assign):
            names = [t.id for t in node.targets if isinstance(t, ast.Name)] + [t.attr for t in node.targets if isinstance(t, ast.Attribute)]
            if any(isinstance(n, ast.Call) and dotted(n.func).split(".")[0] == "random" and dotted(n.func).split(".")[-1] in RANDOM for n in ast.walk(node.value)):
                hit = next((n for n in names if SECRETY.search(n)), None)
                if hit:
                    add("insecure-random", node, 'random is predictable, and the result goes into "%s". Use the secrets module.' % hit)
            if isinstance(parents.get(node), ast.Module) and any(n == "DEBUG" for n in names) and isinstance(node.value, ast.Constant) and node.value.value is True:
                add("py-debug", node, "DEBUG = True exposes internals in error pages. Turn it off outside development.")
            if any(dotted(t).endswith("check_hostname") for t in node.targets) and isinstance(node.value, ast.Constant) and node.value.value is False:
                add("tls-disabled", node, "Hostname checking is turned off, so any certificate is accepted.")
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            value = node.value
            if value.startswith("http://") and len(value) > 9 and not LOCAL_URL.search(value):
                add("http-url", node, "Use https:// instead of http://.")
            parent = parents.get(node)
            is_doc = node.lineno in docstring_lines
            if len(value) >= 10 and not is_doc and "\n" not in value and not re.search(r"\s{2,}", value) and not isinstance(parent, (ast.JoinedStr, ast.FormattedValue)):
                strings.setdefault(value, []).append(node)
            if re.match(r"^[A-Za-z_][\w. \[\],|]*$", value) and len(value) < 80:
                string_words.update(re.findall(r"[A-Za-z_]\w*", value))
        for child in ast.iter_child_nodes(node):
            visit(child)

    def call_checks(node):
        name = dotted(node.func)
        short = name.split(".")[-1]
        kw = {k.arg: k.value for k in node.keywords if k.arg}
        first = node.args[0] if node.args else None
        if name in ("eval", "exec"):
            add("eval", node, "%s runs text as code." % name)
        elif name in ("os.system", "os.popen") and first is not None and not isinstance(first, ast.Constant):
            add("command-injection", node, "The command is built from variable text. Pass an argument list to subprocess instead.")
        elif name.startswith("subprocess.") and isinstance(kw.get("shell"), ast.Constant) and kw["shell"].value is True:
            if first is not None and not isinstance(first, ast.Constant):
                add("command-injection", node, "A shell runs a command built from variable text. Pass a list and drop shell=True.")
            else:
                add("shell-command", node, "The command runs through a shell.")
        elif short in ("execute", "executemany", "executescript", "read_sql", "read_sql_query", "raw") and first is not None and dynamic_text(first):
            add("sql-injection", first, "The query is built by joining text. Use placeholders and pass the values separately.")
        elif name in ("pickle.load", "pickle.loads", "cPickle.load", "cPickle.loads", "marshal.load", "marshal.loads", "shelve.open", "dill.load", "dill.loads"):
            add("py-deserialize", node, "%s can run code from untrusted data. Use JSON, or only load data you wrote." % name)
        elif name in ("yaml.load", "yaml.load_all"):
            loader = dotted(kw["Loader"]) if "Loader" in kw else (dotted(node.args[1]) if len(node.args) > 1 else "")
            if not loader or loader.split(".")[-1] in ("Loader", "UnsafeLoader", "FullLoader"):
                add("py-deserialize", node, "yaml.load without SafeLoader can build arbitrary objects. Use yaml.safe_load.")
        elif name in ("hashlib.md5", "hashlib.sha1") or (name == "hashlib.new" and first is not None and isinstance(first, ast.Constant) and str(first.value).lower() in WEAK):
            if not (isinstance(kw.get("usedforsecurity"), ast.Constant) and kw["usedforsecurity"].value is False):
                add("weak-hash", node, "%s is not safe for passwords or signatures." % (name.split(".")[-1] if name != "hashlib.new" else first.value))
        elif name == "tempfile.mktemp":
            add("py-insecure-temp", node, "mktemp returns a name another process can claim first. Use NamedTemporaryFile or mkstemp.")
        elif name in ("ssl._create_unverified_context",):
            add("tls-disabled", node, "This context does not verify certificates.")
        elif name.startswith("requests.") and short in REQUESTS:
            if "timeout" not in kw and not any(k.arg is None for k in node.keywords):
                add("py-no-timeout", node, "%s has no timeout, so a silent server can hang the program forever." % name)
        if isinstance(kw.get("verify"), ast.Constant) and kw["verify"].value is False:
            add("tls-disabled", node, "verify=False turns certificate checking off.")
        if short == "run" and isinstance(kw.get("debug"), ast.Constant) and kw["debug"].value is True:
            add("py-debug", node, "debug=True exposes an interactive debugger. Turn it off outside development.")
        if "ssl.CERT_NONE" in [dotted(a) for a in list(node.args) + [k.value for k in node.keywords]]:
            add("tls-disabled", node, "CERT_NONE turns certificate checking off.")

    # ---- functions: complexity, size, parameters ----
    def cognitive(fn):
        total = 0
        deep = None

        def walk(node, nest, elif_=False):
            nonlocal total, deep
            if isinstance(node, ast.If):
                total += 1 if elif_ else 1 + nest
                if not elif_ and nest >= MAX_NESTING and deep is None:
                    deep = node
                walk(node.test, nest)
                for s in node.body:
                    walk(s, nest + 1)
                if len(node.orelse) == 1 and isinstance(node.orelse[0], ast.If):
                    walk(node.orelse[0], nest, True)
                elif node.orelse:
                    total += 1
                    for s in node.orelse:
                        walk(s, nest + 1)
                return
            if isinstance(node, LOOPS + TRY_TYPES) or (MATCH and isinstance(node, MATCH)):
                if isinstance(node, LOOPS) or (MATCH and isinstance(node, MATCH)):
                    total += 1 + nest
                    if nest >= MAX_NESTING and deep is None:
                        deep = node
                    for child in ast.iter_child_nodes(node):
                        walk(child, nest + 1)
                else:
                    for s in node.body:
                        walk(s, nest)
                    for h in node.handlers:
                        total += 1 + nest
                        for s in h.body:
                            walk(s, nest + 1)
                    for s in node.orelse + node.finalbody:
                        walk(s, nest)
                return
            if isinstance(node, ast.IfExp):
                total += 1 + nest
                walk(node.test, nest)
                walk(node.body, nest + 1)
                walk(node.orelse, nest + 1)
                return
            if isinstance(node, ast.BoolOp):
                total += 1
            if (isinstance(node, FUNCS) or isinstance(node, ast.Lambda)) and node is not fn:
                for child in ast.iter_child_nodes(node):
                    walk(child, nest + 1)
                return
            for child in ast.iter_child_nodes(node):
                walk(child, nest)

        for s in fn.body:
            walk(s, 0)
        return total, deep

    def cyclomatic(root):
        n = 0
        for node in ast.walk(root):
            if isinstance(node, (ast.If, ast.For, ast.AsyncFor, ast.While, ast.ExceptHandler, ast.IfExp, ast.comprehension)):
                n += 1
            elif isinstance(node, ast.BoolOp):
                n += len(node.values) - 1
            elif MATCH and isinstance(node, MATCH):
                n += len(node.cases)
        return n

    def units(node, inside=False):
        for child in ast.iter_child_nodes(node):
            if isinstance(child, FUNCS):
                if not inside:
                    yield child
            else:
                yield from units(child, inside)

    for fn in units(tree):
        res["functions"] += 1
        total, deep = cognitive(fn)
        res["cognitive"] += total
        name = fn.name
        if total > MAX_COGNITIVE:
            add("cognitive-complexity", fn, "%s has a cognitive complexity of %d, over the allowed %d." % (name, total, MAX_COGNITIVE), start=(fn.lineno, col_of(fn.lineno, fn.col_offset)), end=None)
        if deep is not None:
            add("deep-nesting", deep, "This is nested more than %d levels deep." % MAX_NESTING)
        size = (fn.end_lineno or fn.lineno) - fn.lineno + 1
        if size > MAX_LINES and not test:
            add("function-length", fn, "%s is %d lines long, over the allowed %d." % (name, size, MAX_LINES))
        a = fn.args
        params = [p.arg for p in a.posonlyargs + a.args + a.kwonlyargs] + ([a.vararg.arg] if a.vararg else []) + ([a.kwarg.arg] if a.kwarg else [])
        params = [p for p in params if p not in ("self", "cls")]
        if len(params) > MAX_PARAMS:
            add("too-many-params", fn, "%s takes %d parameters, over the allowed %d." % (name, len(params), MAX_PARAMS))
    res["cyclomatic"] = cyclomatic(tree) + 1

    # Mutable defaults, imports and unused locals need every function, nested ones included.
    for node in ast.walk(tree):
        if isinstance(node, FUNCS + (ast.Lambda,)):
            defaults = list(node.args.defaults) + [d for d in node.args.kw_defaults if d is not None]
            for d in defaults:
                if isinstance(d, (ast.List, ast.Dict, ast.Set)) or (isinstance(d, ast.Call) and isinstance(d.func, ast.Name) and d.func.id in ("list", "dict", "set")):
                    add("py-mutable-default", d, "A mutable default is created once and shared by every call. Use None and create it inside.")
        if isinstance(node, ast.Import):
            for a in node.names:
                imports.append(((a.asname or a.name).split(".")[0], node))
        elif isinstance(node, ast.ImportFrom) and node.module != "__future__":
            for a in node.names:
                if a.name != "*":
                    imports.append((a.asname or a.name, node))
    visit(tree)

    exported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "__all__" for t in node.targets) and isinstance(node.value, (ast.List, ast.Tuple)):
            exported.update(e.value for e in node.value.elts if isinstance(e, ast.Constant))
    if not path.endswith("__init__.py"):
        for name, node in imports:
            if name in refs or name in exported or name in string_words or name == "_":
                continue
            parent = parents.get(node)
            optional = isinstance(parent, TRY_TYPES) and any(h.type is not None and "ImportError" in ast.dump(h.type) for h in parent.handlers)
            if not optional and not (isinstance(parent, ast.If) and "TYPE_CHECKING" in ast.dump(parent.test)):
                add("unused-import", node, '"%s" is imported but never used.' % name)

    for fn in ast.walk(tree):
        if not isinstance(fn, FUNCS) or test:
            continue
        if any(isinstance(n, ast.Name) and n.id in ("locals", "vars", "eval", "exec") for n in ast.walk(fn)):
            continue
        declared = {name for n in ast.walk(fn) if isinstance(n, (ast.Global, ast.Nonlocal)) for name in n.names}
        loads = {n.id for n in ast.walk(fn) if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Load)}
        for n in ast.walk(fn):
            if isinstance(n, (ast.Assign, ast.AnnAssign)):
                targets = n.targets if isinstance(n, ast.Assign) else [n.target]
                for t in targets:
                    if isinstance(t, ast.Name) and t.id not in loads and t.id not in declared and not t.id.startswith("_") and (isinstance(n, ast.Assign) or n.value is not None):
                        add("unused-variable", t, 'The variable "%s" is assigned but never used.' % t.id)

    for value, nodes in strings.items():
        if len(nodes) >= 5 and not test:
            add("duplicate-string", nodes[0], 'The text "%s" appears %d times. Use a constant.' % (value[:30] + ("…" if len(value) > 30 else ""), len(nodes)))

    # ---- comments ----
    directive = re.compile(r"^#\s*(?:noqa|type:|pylint|pyright|mypy|fmt:|isort|pragma|-\*-|!|region|endregion|nosec|ruff|flake8|coding[:=])", re.I)
    # A comment that is code: each line on its own looks like code, and the lines together parse.
    # Prose beside it does not count, so a TODO next to commented-out code cannot hide it.
    def strip_hash(c):
        return c[2][2:] if c[2].startswith("# ") else c[2].lstrip("#")

    def real_code(body):
        try:
            parsed = ast.parse(body)
        except (SyntaxError, ValueError, RecursionError):
            return False
        return any(not (isinstance(s, ast.Expr) and isinstance(s.value, (ast.Name, ast.Constant))) for s in parsed.body)

    def looks_code(text):
        t = text.rstrip()
        if not t.strip():
            return False
        if real_code(t.strip()):
            return True
        return bool(re.match(r"^\s+\S", t)) or t.strip()[0] in ")]}" or t.endswith((",", "(", "[", "{", ":", "\\"))

    group = []
    def flush():
        nonlocal group
        if group and real_code("\n".join(strip_hash(c) for c in group)):
            first, last_c = group[0], group[-1]
            add("commented-code", first, "This comment is code. Delete it; version control remembers.", start=(first[0], first[1]), end=len(lines[last_c[0] - 1]) if first[0] == last_c[0] else None)
        group = []
    last = -2
    for c in comments:
        todo = re.search(r"\b(TODO|FIXME|XXX|HACK)\b", c[2])
        if todo:
            add("todo", ast.Module(body=[], type_ignores=[]), "%s: %s" % (todo.group(1), c[2].lstrip("# ")[:80]), start=(c[0], c[1]), end=len(lines[c[0] - 1]))
        if c[3] and not directive.match(c[2]) and not (c[0] == 1 and c[2].startswith("#!")) and looks_code(strip_hash(c)):
            if c[0] != last + 1:
                flush()
            group.append(c)
            last = c[0]
        else:
            flush()
    flush()

    if not test and len(set(res["tl"])) > MAX_FILE_LINES:
        add("file-length", ast.Module(body=[], type_ignores=[]), "This file has %d lines of code, over the allowed %d." % (len(set(res["tl"])), MAX_FILE_LINES), start=(1, 0), end=1)
    return res


def main():
    sys.setrecursionlimit(10000)
    files = json.load(sys.stdin)
    out = []
    for item in files:
        try:
            out.append(analyze(item))
        except Exception as err:  # one bad file must not lose the rest
            out.append({"path": item.get("path"), "issues": [], "functions": 0, "cyclomatic": 0, "cognitive": 0, "tl": [], "th": [], "error": "%s: %s" % (item.get("path"), err)})
    json.dump(out, sys.stdout)


if __name__ == "__main__":
    main()
