"""Recover canonical stack operations from an Obscura handler table."""

from pathlib import Path
import re
import json

from clean import tokenize

ROLES = (
    "STATE",
    "STACK",
    "LOCALS",
    "FORSTATE",
    "VARARGS",
    "CHILDREN",
    "UPVALUES",
    "ROLL",
    "PUSH",
    "POP",
    "GROUP",
    "CONSTANT",
    "STRING",
    "READER",
    "RESETS",
)


def function_end(source, start):
    stack = []
    for token in tokenize(source[start:]):
        text = token.text
        if token.kind != "name":
            continue
        if text in ("function", "if", "repeat"):
            stack.append(text)
        elif text in ("for", "while"):
            stack.append("loop_pending")
        elif text == "do":
            if stack and stack[-1] == "loop_pending":
                stack[-1] = "loop"
            else:
                stack.append("do")
        elif text in ("end", "until"):
            stack.pop()
            if not stack:
                return start + token.start + len(text)
    raise ValueError("Unclosed function")


def replace_names(source, replacements):
    return re.sub(r"\b[A-Za-z_]\w*\b", lambda m: replacements.get(m[0], m[0]), source)


def strip_junk(body):
    tokens = tokenize(body)
    stack = []
    spans = []
    for token in tokens:
        if token.kind != "name":
            continue
        text = token.text
        if text in ("function", "if", "repeat"):
            stack.append((text, token.start))
        elif text in ("for", "while"):
            stack.append(("pending", token.start))
        elif text == "do":
            if stack and stack[-1][0] == "pending":
                stack[-1] = ("loop", stack[-1][1])
            else:
                stack.append(("do", token.start))
        elif text in ("end", "until"):
            if not stack:
                continue
            kind, start = stack.pop()
            if kind == "do":
                chunk = body[start : token.start + len(text)]
                if re.match(r"do\s+local\s+", chunk) and not re.search(
                    r"\b(?:" + "|".join(ROLES) + r"|a|b|c|ip)\b", chunk
                ):
                    spans.append((start, token.start + len(text)))
    for start, end in sorted(spans, reverse=True):
        body = body[:start] + body[end:]
    return body


def handlers(source):
    interpreters = list(re.finditer(
        r"local function \w+\((\w+),(\w+),\.\.\.\)", source
    ))
    if not interpreters:
        raise ValueError("Missing VM interpreter")
    interpreter = interpreters[-1]
    after = source[interpreter.start() :]
    fields = re.search(r"local F=\{([^}]+)\}", after)[1]
    properties = [item.split("=")[0] for item in fields.split(",")]
    if len(properties) != len(ROLES):
        raise ValueError("Unknown execution frame")
    frame = dict(zip(properties, ROLES))
    definitions = {}
    prefix = source[: interpreter.start()]

    for m in re.finditer(r"\blocal\s+(\w+)\s*=\s*(\d+)\b", prefix):
        definitions[m[1]] = int(m[2])
    result = []
    for match in re.finditer(
        r"(\w+)\[([A-Za-z_]\w*|\d+)\]=function\(F([^)]*)\)", prefix
    ):
        start = prefix.index("function", match.start())
        end = function_end(prefix, start)
        body = prefix[match.end() : end - 3]
        mapping = {}
        for name, prop in re.findall(r"local\s+(\w+)=F\.(\w+)\s*;?", body):
            if prop in frame:
                mapping[name] = frame[prop]
        body = re.sub(r"local\s+\w+=F\.\w+\s*;?", "", body)
        body = replace_names(body, mapping)
        params = ["F"] + [part.strip() for part in match[3].split(",") if part.strip()]
        if len(params) >= 5:
            body = replace_names(body, {params[-1]: "ip"})
        continuation = re.search(r"if STATE\.ip>STATE\.N then", body)
        if continuation:
            body = body[: continuation.start()]

        decoder = re.search(r"a=\(\(a-(\d+)\)%(\d+)\*(\d+)\)%(\d+)", body)
        if decoder:
            body = body[: decoder.start()] + body[decoder.end() :]
        body = strip_junk(body)
        ident = int(match[2]) if match[2].isdigit() else definitions.get(match[2])
        result.append(
            {
                "id": ident,
                "key": match[2],
                "table": match[1],
                "body": body,
                "decoder": list(map(int, decoder.groups())) if decoder else None,
            }
        )
    return result


BINARY_EXPRESSIONS = {
    "a%b": 1,
    "a~=b": 2,
    "not(a==b)": 2,
    "a+b": 3,
    "a<=b": 4,
    "b>=a": 4,
    "a==b": 5,
    "not(a~=b)": 5,
    "a>b": 6,
    "b<a": 6,
    "a*b": 7,
    "a..b": 8,
    "a>=b": 9,
    "b<=a": 9,
    "a/b": 10,
    "a^b": 11,
    "a-b": 12,
    "_floor(a/b)": 13,
    "a<b": 14,
    "b>a": 14,
}


def arithmetic_maps(source):
    result = {}
    unary = {}
    candidates = list(re.finditer(r"local function (\w+)\((\w+),a,b\)", source))
    if not candidates:
        raise ValueError("No arithmetic dispatcher")
    match = candidates[-1]
    end = function_end(source, match.start() + len("local "))
    body = source[match.end() : end - 3]
    for code, expression in re.findall(
        r"(?:if|elseif)\s+\w+==(\d+)\s*then return(.*?)(?=elseif|end)", body
    ):
        key = re.sub(r"\s+", "", expression)
        if key not in BINARY_EXPRESSIONS:
            raise ValueError("Unknown binary " + key)
        result[int(code)] = BINARY_EXPRESSIONS[key]
    candidates = list(re.finditer(r"local function (\w+)\((\w+),a\)", source))
    for candidate in reversed(candidates):
        end = function_end(source, candidate.start() + len("local "))
        body = source[candidate.end() : end - 3]
        clauses = re.findall(
            r"(?:if|elseif)\s+\w+==(\d+)\s*then return(.*?)(?=elseif|end)", body
        )
        if len(clauses) == 3:
            for code, expression in clauses:
                expression = re.sub(r"\s+", "", expression)
                expression = re.sub(
                    r"\bnot\(?not\(?not\(?a\)?\)?\)?", "nota", expression
                )
                if expression not in {"nota", "-a", "#a"}:
                    break
                unary[int(code)] = {"nota": 1, "-a": 2, "#a": 3}[expression]
            if len(unary) == 3:
                break
    if len(result) != 14 or len(unary) != 3:
        raise ValueError("Incomplete arithmetic table")
    return result, unary


def classify_body(body):
    """Identify execution effects after frame aliases and dispatch are removed."""
    body = re.sub(r"\s+", " ", body).strip()

    def one(op, a="a", b="b"):
        return [(op, a, b)]

    if not body:
        return one(61)
    if "CHILDREN[" in body:
        return one(28)
    if "VARARGS" in body:
        return one(7)
    if "STATE.ret=" in body:
        return one(12 if "GROUP()" in body else 37)
    if "FORSTATE[" in body:
        return one(4 if re.search(r"FORSTATE\[b\]=\{", body) else 2)
    if "#c" in body and "STATE.ip=b+1" in body:
        return one(35)
    if "CONSTANT(a,ip)" in body:
        if re.search(r"ENV\[[^]]+\]=", body):
            return one(29)
        if "ENV[" in body:
            return one(13)
        return one(38)
    if "GROUP()" in body:
        if "base=" in body or "+base]" in body:
            return one(18)
        if "b~=1" in body or "b==1" in body:
            return one(5)
        return one(25)
    if re.search(r"\b\w+\(\w+\(\w+,1,\w+\)\)", body) and (
        "b~=1" in body or "b==1" in body
    ):
        return one(21)
    if "STATE.ip=a+1" in body:
        if re.search(r"if (?:not )?v then STATE\.ip=", body):
            false_branch = bool(re.search(r"if not v then STATE\.ip=", body))
            pops = "POP()" in body or re.search(r"STATE\.sp=[^; ]+-\d+", body)
            return one(
                (36 if false_branch else 31) if pops else (1 if false_branch else 39)
            )
        return one(15)
    fused = fused_operations(body)
    if fused is not None:
        return fused
    if "UPVALUES[" in body and "LOCALS[" not in body:
        if re.search(r"\w+\[1\]=v\b", body):
            return one(14)
        if re.search(r"\bUPVALUES\[(?:a\+1|1\+a|a-\(-1\))\]", body):
            if "PUSH(NIL)" in body or re.search(r"=\(NIL\)", body):
                return one(65)
            return one(26)
        if "UPVALUES[b+1]" in body:
            if "while " in body or "for " in body:
                return one(70)
            swaps = len(re.findall(r"STACK\[\w+\]=STACK\[\w+-\d+\]", body))
            return one(20 if swaps else 19) + one(26, "b", 0)
    if "LOCALS[" in body:
        if re.search(r"LOCALS\[a\]=nil", body):
            return one(8)
        if "not " in body and re.search(r"\w+\[1\]=nil", body):
            return one(33)
        if re.search(r"LOCALS\[a\]=v\b", body):
            return one(24)
        if "LOCALS[b]" in body and re.search(r"\bc\[1\]", body):
            return one(71)
        if "UPVALUES[b+1]" in body and re.search(r"\bc\[1\]", body):
            return one(72)
        cell_write = bool(re.search(r"\w+\[1\]=(?!nil\b|true\b)(?:v|\w+[ab]v)\b", body))
        if cell_write:
            if "LOCALS[b]" in body:
                if "UPVALUES[a+1]" in body:
                    return one(67)
                if "for " in body or "while " in body:
                    return one(64)
                return one(17) + one(10, "b", 0)
            if "({})" in body or "PUSH({})" in body:
                return one(66)
            return one(17)
        if "LOCALS[b]" in body:
            return one(62)
        if "UPVALUES[b+1]" in body:
            return one(63)
        if "LOCALS[a]" in body:
            is_cell = bool(re.search(r"\b\w+ and \w+\[1\]", body))
            if "PUSH(NIL)" in body or re.search(r"=\(NIL\)", body):
                return one(10) + one(3, 0, 0)
            if re.search(r"for \w+=1,b do POP\(\)", body):
                return one(68)
            return one(10 if is_cell else 6)
    if re.search(r"local r=not\(x==y\)", body):
        return one(16, 2, 0)
    if re.search(r"local r=not\(x~=y\)", body):
        return one(16, 5, 0)
    direct = re.search(r"local r=([xy])([+*/%^<>~=.-]+)([xy])\b", body)
    if direct:
        left, operator, right = direct.groups()
        expr = ("a" if left == "x" else "b") + operator + ("a" if right == "x" else "b")
        if expr in BINARY_EXPRESSIONS:
            return one(16, BINARY_EXPRESSIONS[expr], 0)
        reverse = "a" + operator + "b"
        if reverse in BINARY_EXPRESSIONS:
            return one(20, 0, 0) + one(16, BINARY_EXPRESSIONS[reverse], 0)
        raise ValueError("Unrecognized inlined arithmetic " + expr)
    if re.search(r"\b\w+\(a,x,y\)", body):
        return one(16)
    if re.search(r"\b\w+\(a,x\)", body):
        return one(34)
    if "a==1" in body:
        return one(27)
    if "({})" in body or "PUSH({})" in body:
        number = body.count("{}")
        return one(22) * number
    if "PUSH(NIL)" in body or re.search(r"=\(NIL\)", body):
        if "while " in body or "for " in body:
            return one(69)
        return one(3)
    if "PUSH(MARKER)" in body or re.search(r"=\(MARKER\)", body):
        return one(9)
    swaps = len(re.findall(r"STACK\[\w+\]=STACK\[\w+-\d+\]", body))
    if swaps:
        return one(20) * swaps
    if "POP()" in body or "STATE.sp=" in body:

        if re.search(r"(?:local )?\w+=\w+\[\w+\]", body):
            reads = re.findall(r"local (\w+)=(\w+)\[(\w+)\]", body)
            if any(receiver not in {"STACK"} for _, receiver, _ in reads):
                return one(30)
        assignment = re.search(r"\b(\w+)\[\w+\]=\w+\s*$", body)
        if assignment:
            receiver = re.escape(assignment[1])
            if re.search(r"\b" + receiver + r"=POP\(\)", body):
                return one(32)
            peek = re.search(r"\b" + receiver + r"=STACK\[STATE.sp\]", body)
            if peek:
                if re.search(r"STATE.sp=STATE.sp-\d+", body[peek.end() :]):




                    return one(32)
                return one(23)

            if re.search(r"\b" + receiver + r"=STACK\[\w+\]", body):
                return one(32)
            raise ValueError("Cannot determine table receiver stack effect: " + body)
    if "while " in body or "for " in body:
        if re.search(r"=\(NIL\)", body):
            return one(69)
        if "PUSH(STACK[STATE.sp])" in body:
            return one(11) + one(19, 0, 0)
        return one(11)
    if re.search(r"PUSH\(STACK\[STATE.sp\]\)|=\(STACK\[STATE.sp\]\)", body):
        return one(19)
    raise ValueError("Unknown handler: " + body)


def fused_operations(body):
    """Recognize independent frame effects in their original evaluation order."""
    if re.search(r"\bc\[1\]", body) or "not checkLicense[2]" in body:
        return None
    effects = []
    for match in re.finditer(
        r"local\s+(\w+)=(LOCALS|UPVALUES)\[([ab])(?:\+1)?\]", body
    ):
        alias, frame, operand = match.groups()
        following = body[match.end() :]
        written = re.search(r"\b" + re.escape(alias) + r"\[1\]=([^ ;]+)", following)
        read = re.search(
            r"\b" + re.escape(alias) + r"\s+and\s+" + re.escape(alias) + r"\[1\]",
            following,
        )
        if written and (read is None or written.start() < read.start()):
            if written[1] == "nil":
                return None
            opcode = 17 if frame == "LOCALS" else 14
        elif read:
            opcode = 10 if frame == "LOCALS" else 26
        else:
            continue
        effects.append((match.start(), opcode, operand, 0))
    for match in re.finditer(r"for\s+\w+=1,([ab])\s+do\s+POP\(\)", body):
        effects.append((match.start(), 11, match[1], 0))
    for match in re.finditer(
        r"do local \w+=1 local \w+=([ab]) while \w+<=\w+ do POP\(\)", body
    ):
        effects.append((match.start(), 11, match[1], 0))
    for match in re.finditer(r"STACK\[\w+\]=STACK\[\w+-\d+\]", body):
        effects.append((match.start(), 20, 0, 0))
    for match in re.finditer(r"PUSH\(\{\}\)|=\(\{\}\)", body):
        effects.append((match.start(), 22, 0, 0))
    for match in re.finditer(r"PUSH\(STACK\[STATE.sp\]\)|=\(STACK\[STATE.sp\]\)", body):
        effects.append((match.start(), 19, 0, 0))
    for match in re.finditer(r"PUSH\(NIL\)|=\(NIL\)", body):
        effects.append((match.start(), 3, 0, 0))
    if len(effects) < 2:
        return None
    return [(opcode, a, b) for _, opcode, a, b in sorted(effects)]


def classify(source):
    rows = handlers(source)
    nil_candidates = []
    for row in rows:
        nil_candidates.extend(
            re.findall(r"if v==nil then STACK\[STATE.sp\]=(\w+)", row["body"])
        )
    nil = max(set(nil_candidates), key=nil_candidates.count)
    interpreter = source[
        list(re.finditer(r"local function \w+\(\w+,\w+,\.\.\.\)", source))[-1].start() :
    ]
    marker = re.search(r"while p>\d+ and \w+\[p\]~=(\w+)", interpreter)[1]
    environment = list(
        re.finditer(r"return\(function\(\.\.\.\)local (\w+)=\(function", source)
    )[-1][1]
    maps = [
        list(map(int, m[1].split(",")))
        for m in re.finditer(r"local\s+\w+=\{([0-9,]+)\}", source)
        if len(m[1].split(",")) == 117
    ]
    used = set(maps[-1])
    result = {}
    for row in rows:
        if row["id"] not in used:
            continue
        body = replace_names(
            row["body"], {nil: "NIL", marker: "MARKER", environment: "ENV"}
        )
        try:
            operations = classify_body(body)
        except ValueError as error:
            raise ValueError(f"Handler {row['id']}: {error}") from error
        result[row["id"]] = {
            "ops": operations,
            "a_decoder": row["decoder"],
            "body": body,
        }
    binary, unary = arithmetic_maps(source)
    return {
        "handlers": result,
        "binary": binary,
        "unary": unary,
        "constant_ops": [
            op
            for op, row in result.items()
            if any(item[0] in (13, 29, 38) for item in row["ops"])
        ],
    }


def normalize_rows(rows, profile):
    """Expand fused handlers and relocate every branch into canonical addresses."""
    output = []
    addresses = {}
    for row in rows:
        addresses[row["ip"]] = len(output) + 1
        physical = row["op"]
        handler = profile["handlers"].get(physical)
        if handler is None:
            raise ValueError(f"Unknown physical handler {physical}")
        values = {"a": row.get("a", 0), "b": row.get("b", 0)}
        if handler["a_decoder"]:
            offset, modulus, multiplier, final_modulus = handler["a_decoder"]
            values["a"] = (
                (values["a"] - offset) % modulus * multiplier
            ) % final_modulus
        for canonical, a_source, b_source in handler["ops"]:
            item = dict(row)
            item.update(
                {
                    "physical_op": physical,
                    "op": canonical,
                    "a": values.get(a_source, a_source),
                    "b": values.get(b_source, b_source),
                    "original_ip": row.get("original_ip", row["ip"]),
                    "ip": len(output) + 1,
                }
            )
            if canonical == 16 and a_source == "a":
                item["a"] = profile["binary"][item["a"]]
            if canonical == 34:
                item["a"] = profile["unary"][item["a"]]
            if canonical in (71, 72):
                extra = row.get("decoded_extra")
                if not extra:
                    raise ValueError("Missing binary superinstruction subcode")
                item["binary_subcode"] = profile["binary"][extra[0]]
            output.append(item)
    if rows:
        addresses[max(row["ip"] for row in rows) + 1] = len(output) + 1
    for row in output:
        if row["op"] in (1, 2, 4, 15, 31, 36, 39):
            target = row["a"] + 1
            if target not in addresses:
                raise ValueError(f"Invalid branch destination {target}")
            row["a"] = addresses[target] - 1
        if row["op"] == 35:
            target = row["b"] + 1
            if target not in addresses:
                raise ValueError(f"Invalid iterator destination {target}")
            row["b"] = addresses[target] - 1
    return output


def find_user_entry(document):
    """Locate a self-contained tail after the service's protection closures."""
    from cfg import build_cfg
    from progress import emit
    from extract_user import (
        extract,
        DependencyExtractionContext,
        validate_independent_entry,
    )

    functions = {function["id"]: function for function in document["functions"]}
    root = functions[document.get("entry", document["functions"][0]["id"])]

    def protection(ident):
        function = functions[ident]
        text = "\n".join(
            row.get("constant", {}).get("text", "")
            for row in function.get("instructions", [])
        )
        if re.search(r"(?:https?://)?(?:api\.)?obscuravm\.com|\[Obscura\]", text, re.I):
            return True
        return any(protection(child) for child in function["children"])

    protected = [
        index for index, child in enumerate(root["children"]) if protection(child)
    ]
    if not protected:
        raise ValueError("No protection/user closure boundary found")
    last_protected = max(protected)
    user_closures = [
        row["ip"]
        for row in root["instructions"]
        if row["op"] == 28 and row["a"] > last_protected
    ]
    if not user_closures:
        raise ValueError("No user closures after protection boundary")
    graph = build_cfg(root, document.get("operands_normalized", False))
    owner = {
        row["ip"]: blockid
        for blockid, block in graph["blocks"].items()
        for row in block["instructions"]
    }
    blocks = {owner[ip] for ip in user_closures if ip in owner}
    common = set.intersection(*(set(graph["dominators"][block]) for block in blocks))
    if not common:
        raise ValueError("User closures have no common dominator")
    boundary = max(common, key=lambda block: len(graph["dominators"][block]))
    prefix = []
    for row in graph["blocks"][boundary]["instructions"]:
        if row["ip"] in user_closures:
            break
        prefix.append(row["ip"])
    candidates = []
    dependency_context = None
    for candidate_index, address in enumerate(reversed(prefix), 1):
        emit("boundary", current=candidate_index, total=len(prefix))
        try:
            region = extract(document, address, _root_only=True)
            kept_root = region["functions"][0]
            if any(
                child in root["children"][: last_protected + 1]
                for child in kept_root["children"]
            ):
                continue
            if dependency_context is None:
                dependency_context = DependencyExtractionContext(document)
            region = dependency_context.extract(address, _proof_only=True)
            validate_independent_entry(region)
        except (ValueError, KeyError, IndexError):
            continue
        size = len(kept_root["instructions"])
        candidates.append((size, address))
    if not candidates:
        raise ValueError("No independent user entry can be proved")
    return max(candidates)[1]


def _is_terminal_module_call(root, child_index, operands_normalized, protected_indices=()):
    """Prove the complete wrapper only runs protection and one user module.

    Closedness proves that a function can run independently; it does not prove
    that it is the user module.  Follow a small binding-only wrapper from its
    actual entry, allowing opaque protection calls before the terminal module
    call. Unknown locals, other calls, branches, and root effects fail closed.
    """
    from cfg import normalize
    from extract_user import reachable_instructions

    rows = normalize(root, operands_normalized)
    reachable = reachable_instructions(
        {**root, "instructions": rows}, root.get("entry_ip", 1)
    )
    constructors = [row for row in rows if row["ip"] in reachable
                    and row["op"] == 28 and row["a"] == child_index]
    if len(constructors) != 1:
        return False
    protected_indices = set(protected_indices)
    instructions = {row["ip"]: row for row in rows}
    address = root.get("entry_ip", 1)
    stack, bindings, visited = [], {}, set()
    called = False

    def scalar(value):
        return value not in ("marker", "pack", "protection_pack")

    def pop_group():
        marker = len(stack) - 1
        while marker >= 0 and stack[marker] != "marker":
            marker -= 1
        values = stack[marker + 1 :]
        del stack[max(0, marker) :]
        return values

    while address in instructions and address not in visited:
        visited.add(address)
        row = instructions[address]
        op, a, b = row["op"], row["a"], row["b"]
        if op == 28:
            if a == child_index:
                stack.append("module")
            elif a in protected_indices:
                stack.append("protection")
            else:
                return False
        elif op == 8:
            bindings.pop(a, None)
        elif op == 33:
            if a in bindings and bindings[a][0] != "cell":
                return False
            bindings[a] = ("cell", "nil")
        elif op in (17, 24, 42, 43, 44, 45):
            if not stack or not scalar(stack[-1]):
                return False
            kind = "raw" if op == 24 else "cell"
            if kind == "cell" and a in bindings and bindings[a][0] != "cell":
                return False
            bindings[a] = (kind, stack.pop())
        elif op in (6, 10, 40, 41):
            kind = "raw" if op == 6 else "cell"
            if a not in bindings or bindings[a][0] != kind or bindings[a][1] == "unknown":
                return False
            stack.append(bindings[a][1])
        elif op == 9:
            stack.append("marker")
        elif op in (19, 57):
            if not stack or not scalar(stack[-1]):
                return False
            stack.append(stack[-1])
        elif op == 20:
            if len(stack) < 2 or not all(scalar(value) for value in stack[-2:]):
                return False
            stack[-1], stack[-2] = stack[-2], stack[-1]
        elif op in (11, 58):
            if a < 0 or len(stack) < a or (a and not all(scalar(value) for value in stack[-a:])):
                return False
            if a:
                del stack[-a:]
        elif op in (5, 21):
            if called:
                return False
            if op == 5:
                values = pop_group()
            else:
                if a != 0 or not stack:
                    return False
                values = [stack.pop()]
            if values == ["protection"]:
                # A protection closure may mutate captured cells. No earlier
                # local value remains proven after its opaque invocation.
                bindings = {slot: (kind, "unknown")
                            for slot, (kind, _) in bindings.items()}
                stack.append("protection_pack" if b == 1 else "protection_result")
                address += 1
                continue
            if values != ["module"]:
                return False
            called = True
            stack.append("pack" if b == 1 else "result")
        elif op == 25:
            values = pop_group()
            allowed = ("result", "pack") if called else ("protection_result", "protection_pack")
            if a < 0 or any(value not in allowed for value in values):
                return False
            stack.extend(["result" if called else "protection_result"] * a)
        elif op in (12, 37):
            if op == 12:
                values = pop_group()
            else:
                if a < 0 or len(stack) < a or (a and not all(scalar(value) for value in stack[-a:])):
                    return False
                values = stack[-a:] if a else []
                if a:
                    del stack[-a:]
            return (
                called
                and all(value in ("result", "pack") for value in values)
                and all(value == "marker" for value in stack)
            )
        elif op == 15:
            address = a + 1
            continue
        elif op != 61:
            return False
        address += 1
    return False


def find_user_module(document):
    """Find a standalone user closure when the VM root is only a wrapper.

    Some payloads construct the source as a child prototype rather than leaving
    an independently executable tail in the root wrapper.  Candidate roots
    must be the sole instantiated child after the last protection closure,
    feed a proven terminal wrapper invocation, and pass the same closed-entry
    proof as an ordinary extracted tail.  A closed local helper is not enough.
    """
    from extract_user import (
        MissingEntryLocals,
        extract,
        extract_with_dependencies,
        reachable_instructions,
        validate_independent_entry,
    )

    functions = {function["id"]: function for function in document["functions"]}
    root_id = document.get("entry", document["functions"][0]["id"])
    root = functions[root_id]
    memo = {}

    def protection(ident, visiting=None):
        if ident in memo:
            return memo[ident]
        visiting = set() if visiting is None else visiting
        if ident in visiting:
            return False
        visiting.add(ident)
        function = functions[ident]
        text = "\n".join(
            row.get("constant", {}).get("text", "")
            for row in function.get("instructions", [])
        )
        result = bool(
            re.search(
                r"(?:https?://)?(?:api\.)?obscuravm\.com|\[Obscura\]", text, re.I
            )
        ) or any(protection(child, visiting) for child in function["children"])
        visiting.remove(ident)
        memo[ident] = result
        return result

    protected_indices = [
        index for index, child in enumerate(root["children"]) if protection(child)
    ]
    if not protected_indices:
        raise ValueError("No protection/user closure boundary found")
    last_protected = max(protected_indices)
    reachable = reachable_instructions(root, root.get("entry_ip", 1))
    candidates = sorted(
        {
            row["a"]
            for row in root["instructions"]
            if row["ip"] in reachable and row["op"] == 28 and row["a"] > last_protected
        }
    )
    if not candidates:
        raise ValueError("No user closures after protection boundary")
    if len(candidates) != 1 or not _is_terminal_module_call(
        root, candidates[0], document.get("operands_normalized", False), protected_indices
    ):
        raise ValueError("User closures do not form a single terminal module")

    protected_functions = set()

    def collect_protected(ident):
        if ident in protected_functions:
            return
        protected_functions.add(ident)
        for child in functions[ident]["children"]:
            collect_protected(child)

    for index in protected_indices:
        collect_protected(root["children"][index])

    def subtree_size(ident):
        reached = set()
        pending = [ident]
        instruction_count = 0
        while pending:
            current = pending.pop()
            if current in reached:
                continue
            reached.add(current)
            function = functions[current]
            instruction_count += len(function.get("instructions", []))
            pending.extend(function.get("children", []))
        return len(reached), instruction_count

    ranked = []
    for child_index in candidates:
        child_id = root["children"][child_index]
        if protection(child_id):
            continue
        function_count, instruction_count = subtree_size(child_id)
        ranked.append((function_count, instruction_count, -child_index, child_id))



    ranked.sort(reverse=True)
    for _, _, _, child_id in ranked:
        function = functions[child_id]
        if function.get("upvalues") or function.get("params", 0):
            continue
        try:
            region = extract(document, 1, root_id=child_id)
            try:
                validate_independent_entry(region)
            except MissingEntryLocals:
                region = extract_with_dependencies(document, 1, root_id=child_id)
                validate_independent_entry(region)
        except (ValueError, KeyError, IndexError):
            continue
        if any(function["id"] in protected_functions for function in region["functions"]):
            continue


        return child_id, 1
    raise ValueError("No independent user child module can be proved")


def _inline_literal(row):
    """Read scalar IR literals for boundary proofs; never evaluate source."""
    from clean import decode_string

    constant = row.get("constant", {})
    if "text" in constant:
        return constant["text"]
    value = constant.get("lua", "")
    if value == "nil":
        return None
    if value in ("true", "false"):
        return value == "true"
    if value.startswith(('"', "'")):
        return decode_string(value).decode("utf-8")
    if re.fullmatch(r"-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?", value):
        return float(value)
    raise ValueError("Inline boundary contains a nonliteral constant")


def _inline_expression(rows):
    """Symbolically read a small pure stack expression, recording its calls."""
    stack, calls = [], []
    marker = ("marker",)

    def pop():
        if not stack:
            raise ValueError("Inline expression needs an earlier stack value")
        return stack.pop()

    returned = None
    for index, row in enumerate(rows):
        op, a, b = row["op"], row["a"], row["b"]
        if op == 3:
            stack.append(("literal", None))
        elif op == 9:
            stack.append(marker)
        elif op == 10:
            stack.append(("cell", a))
        elif op == 13:
            stack.append(("global", _inline_literal(row)))
        elif op == 19:
            value = pop()
            stack.extend((value, value))
        elif op == 20:
            right, left = pop(), pop()
            stack.extend((right, left))
        elif op == 22:
            stack.append(("table", {}))
        elif op == 23:
            value, key, table = pop(), pop(), pop()
            if table[0] != "table" or key[0] != "literal" or not isinstance(key[1], str):
                raise ValueError("Inline table field is not a literal construction")
            if key[1] in table[1]:
                raise ValueError("Inline config contains duplicate fields")
            table[1][key[1]] = value
            stack.append(table)
        elif op == 27:
            stack.append(("literal", a == 1))
        elif op == 30:
            key, receiver = pop(), pop()
            stack.append(("index", receiver, key))
        elif op == 38:
            stack.append(("literal", _inline_literal(row)))
        elif op == 11:
            if not isinstance(a, int) or a < 0:
                raise ValueError("Invalid inline expression drop")
            for _ in range(a):
                pop()
        elif op == 21:
            arguments = [pop() for _ in range(a)][::-1]
            callee = pop()
            value = ("call", callee, arguments, b)
            calls.append(value)
            stack.append(value)
        elif op in (12, 37):
            if index != len(rows) - 1:
                raise ValueError("Inline expression continues after its return")
            if op == 12:
                values = []
                while stack and stack[-1] != marker:
                    values.append(pop())
                if not stack:
                    raise ValueError("Inline return has no result marker")
                pop()
                returned = values[::-1]
            else:
                returned = [pop() for _ in range(a)][::-1]
        elif op != 61:
            raise ValueError(f"Effectful inline expression operation {op}")
    return stack, calls, returned


def _inline_error_arm(rows):
    # Table lookup could run a metamethod even when its result is discarded.
    # The guard arm is narrower than the terminal-config expression grammar.
    if any(row["op"] not in (3, 11, 13, 19, 20, 21, 27, 38, 61) for row in rows):
        return False
    try:
        if any(row["op"] == 13 and _inline_literal(row) != "error" for row in rows):
            return False
        stack, calls, returned = _inline_expression(rows)
    except (ValueError, UnicodeError, IndexError, TypeError):
        return False
    if stack or returned is not None or len(calls) != 1:
        return False
    _, callee, arguments, multiret = calls[0]
    return (
        callee == ("global", "error")
        and multiret == 0
        and len(arguments) == 2
        and arguments[0][0] == "literal"
        and isinstance(arguments[0][1], str)
        and re.search(r"Detected and blocked by Obscura", arguments[0][1], re.I)
        is not None
        and arguments[1] == ("literal", 0)
    )


def _inline_terminal_load(rows, module_slot):
    """Prove the terminal expression calls the new module with literal config."""
    markers = [index for index, row in enumerate(rows) if row["op"] == 9]
    if not markers:
        return False
    try:
        stack, calls, returned = _inline_expression(rows[markers[-1]:])
    except (ValueError, UnicodeError, IndexError, TypeError):
        return False
    if stack or len(calls) != 1 or returned != calls:
        return False
    _, callee, arguments, multiret = calls[0]
    if (
        callee != ("index", ("cell", module_slot), ("literal", "Load"))
        or multiret != 1
        or len(arguments) != 1
        or arguments[0][0] != "table"
    ):
        return False
    config = arguments[0][1]
    if not all(value[0] == "literal" for value in config.values()):
        return False
    return all(
        key in config and isinstance(config[key][1], str) and bool(config[key][1])
        for key in ("token", "slug", "main")
    )


def _inline_module_stable(region, module_slot):
    """Ensure the terminal receiver is still the table created at the join."""
    functions = {function["id"]: function for function in region["functions"]}
    root_id = region["entry"]
    root = functions[root_id]
    writes = []
    for row in root["instructions"]:
        op, a, b = row["op"], row["a"], row["b"]
        if (
            (op in (8, 17, 24, 33, 42, 43, 44, 45, 66) and a == module_slot)
            or (op in (2, 4, 64, 67) and b == module_slot)
            or (op == 35 and module_slot in (row.get("decoded_extra") or []))
        ):
            writes.append(op)
    if sorted(writes) != [17, 33]:
        return False

    def visit(ident, captures):
        function = functions[ident]
        binding = (root_id, module_slot)
        if function.get("native") and binding in captures:
            return False
        for row in function.get("instructions", []):
            if row["op"] in (14, 55, 56) and captures[row["a"]] == binding:
                return False
        for child_id in function["children"]:
            child = functions[child_id]
            bindings = [
                (ident, slot) if local else captures[slot]
                for local, slot in child.get("upvalues", [])
            ]
            if not visit(child_id, bindings):
                return False
        return True

    return visit(root_id, [])


def find_inline_protection_entry(document):
    """Prove an inline anti-tamper/key-system boundary using the root CFG.

    This path deliberately recognizes only a pure Obscura error-guard diamond
    followed immediately by a new module table. The extracted region must end
    in that same module's Load(literal_config) call and pass the existing closed
    entry proof. It identifies a loader core, not the remote user payload.
    """
    from cfg import build_cfg
    from extract_user import extract_with_dependencies, validate_independent_entry

    functions = {function["id"]: function for function in document["functions"]}
    root = functions[document.get("entry", document["functions"][0]["id"])]
    graph = build_cfg(root, document.get("operands_normalized", False))
    blocks = graph["blocks"]
    terminals = [block for block in blocks.values()
                 if block["instructions"][-1]["op"] in (12, 37)]
    if not terminals:
        raise ValueError("Inline wrapper has no terminal return")
    structural = {}
    for error_id, arm in blocks.items():
        if not _inline_error_arm(arm["instructions"]):
            continue
        if len(arm["predecessors"]) != 1 or len(arm["successors"]) != 1:
            continue
        guard_id = arm["predecessors"][0]
        guard = blocks[guard_id]
        join_id = arm["successors"][0]
        if (
            guard["instructions"][-1]["op"] not in (31, 36)
            or len(guard["successors"]) != 2
            or set(guard["successors"]) != {error_id, join_id}
            or graph["ipdom"].get(guard_id) != join_id
            or not join_id
        ):
            continue
        join = blocks[join_id]
        rows = join["instructions"]
        # This is the natural continuation of the guard, never an arbitrary
        # later suffix that could discard earlier module effects.
        if len(rows) < 3 or [row["op"] for row in rows[:3]] != [22, 33, 17]:
            continue
        module_slot = rows[1]["a"]
        if rows[2]["a"] != module_slot:
            continue
        if any(join_id not in graph["dominators"][block["id"]] for block in terminals):
            continue
        structural[join_id] = (rows[0]["ip"], module_slot)
    if len(structural) > 1:
        # A later join may also be independently executable while discarding
        # initialization after the earlier guard. Never choose that suffix.
        raise ValueError("Ambiguous inline loader-core boundaries")
    candidates = {}
    for join_id, (address, module_slot) in structural.items():
        if not all(_inline_terminal_load(block["instructions"], module_slot)
                   for block in terminals):
            continue
        try:
            region = extract_with_dependencies(document, address)
            validate_independent_entry(region)
            if not _inline_module_stable(region, module_slot):
                continue
        except (ValueError, KeyError, IndexError):
            continue
        literals = []
        for function in region["functions"]:
            for row in function.get("instructions", []):
                if "constant" not in row:
                    continue
                try:
                    value = _inline_literal(row)
                except (ValueError, UnicodeError):
                    continue
                if isinstance(value, str):
                    literals.append(value)
        text = "\n".join(literals)
        if re.search(r"Detected and blocked by Obscura", text, re.I):
            continue
        candidates[join_id] = address
    if not candidates:
        raise ValueError("No independent inline loader-core boundary can be proved")
    # Dominance orders execution even when blocks have randomized addresses.
    earliest = [node for node in candidates
                if all(node in graph["dominators"][other] for other in candidates)]
    if len(earliest) != 1:
        raise ValueError("Ambiguous inline loader-core boundaries")
    return candidates[earliest[0]]


def main():
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("payload", type=Path)
    parser.add_argument("-o", "--output", required=True, type=Path)
    args = parser.parse_args()
    profile = classify(args.payload.read_text(encoding="utf-8-sig"))
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(profile, indent=2) + "\n", encoding="utf-8")
    print(f"Classified {len(profile['handlers'])} handlers")


if __name__ == "__main__":
    main()
