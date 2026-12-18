"""Recover control flow from decoded Obscura instructions."""

from collections import defaultdict, deque
from copy import deepcopy
import json
from pathlib import Path
import sys

try:
    from lift import A_DECODERS
except ImportError:
    sys.path.insert(0, str(Path(__file__).resolve().parent / "deobf"))
    from lift import A_DECODERS


CONDITIONAL = {1, 2, 4, 31, 35, 36, 39}
RETURNS = {12, 37}


def normalize(function, operands_normalized=False):
    """Return copies with all encoded local/upvalue operands decoded."""
    rows = deepcopy(function.get("instructions", []))
    if not operands_normalized:
        for row in rows:
            if row["op"] in A_DECODERS:
                offset, multiplier = A_DECODERS[row["op"]]
                row["a"] = ((row["a"] - offset) % 16777213 * multiplier) % 16777213
    return rows


def build_cfg(function, operands_normalized=False):
    """Build reachable basic blocks with direct jumps threaded out.

    Zero identifies the synthetic function exit. Conditional successor lists
    put fallthrough first and taken branch second. Instructions preserve their
    original addresses so diagnostics can point back into the decoded listing.
    """
    rows = normalize(function, operands_normalized)
    instructions = {row["ip"]: row for row in rows}
    if not instructions:
        return {"entry": 0, "blocks": {}, "ipdom": {}, "loops": {}}
    threaded = {}

    def resolve(address):
        if address in threaded:
            return threaded[address]
        path = []
        active = set()
        while address in instructions and instructions[address]["op"] == 15:
            if address in active:
                raise ValueError(
                    f"Function {function['id']} has an unconditional jump cycle at {address}"
                )
            if address in threaded:
                address = threaded[address]
                break
            active.add(address)
            path.append(address)
            address = instructions[address]["a"] + 1
        if address not in instructions:
            address = 0
        for previous in path:
            threaded[previous] = address
        return address

    def successors(row):
        op = row["op"]
        if op in RETURNS:
            return [0]
        if op in CONDITIONAL:
            target = row["b"] + 1 if op == 35 else row["a"] + 1
            return [resolve(row["ip"] + 1), resolve(target)]
        return [resolve(row["ip"] + 1)]

    entry = resolve(function.get("entry_ip", 1))
    edges = {}
    pending = [entry]
    while pending:
        address = pending.pop()
        if not address or address in edges:
            continue
        edges[address] = successors(instructions[address])
        pending.extend(edges[address])
    incoming = defaultdict(set)
    leaders = {entry}
    for address, targets in edges.items():
        for target in targets:
            incoming[target].add(address)
        if instructions[address]["op"] in CONDITIONAL:
            leaders.update(targets)
        if instructions[address]["op"] == 2:


            leaders.add(address)
    leaders.update(address for address, parents in incoming.items() if len(parents) > 1)
    leaders.discard(0)

    blocks = {}
    owner = {}
    pending = deque([entry])
    while pending:
        start = pending.popleft()
        if not start or start in blocks:
            continue
        block_rows = []
        address = start
        while address:
            if address in owner:
                raise ValueError(f"Overlapping blocks at {address}")
            owner[address] = start
            row = instructions[address]
            block_rows.append(row)
            targets = edges[address]
            if row["op"] in CONDITIONAL | RETURNS:
                break
            following = targets[0]
            if following == 0 or following in leaders:
                break
            address = following
        targets = edges[block_rows[-1]["ip"]]
        blocks[start] = {"id": start, "instructions": block_rows, "successors": targets}
        pending.extend(targets)

    parents = defaultdict(set)
    for block_id, block in blocks.items():
        for target in block["successors"]:
            parents[target].add(block_id)
    for block_id, block in blocks.items():
        block["predecessors"] = sorted(parents[block_id])

    nodes = set(blocks) | {0}
    dom = {node: ({node} if node == entry else set(nodes)) for node in nodes}
    changed = True
    while changed:
        changed = False
        for node in nodes - {entry}:
            predecessors = parents[node]
            common = (
                set.intersection(*(dom[parent] for parent in predecessors))
                if predecessors
                else set()
            )
            candidate = common | {node}
            if candidate != dom[node]:
                dom[node] = candidate
                changed = True


    can_exit = {0}
    pending = [0]
    while pending:
        for previous in parents[pending.pop()]:
            if previous not in can_exit:
                can_exit.add(previous)
                pending.append(previous)
    pdom = {
        node: ({node} if node == 0 or node not in can_exit else set(can_exit))
        for node in nodes
    }
    changed = True
    while changed:
        changed = False
        for node in can_exit - {0}:
            targets = blocks[node]["successors"]
            candidate = set.intersection(*(pdom[target] for target in targets)) | {node}
            if candidate != pdom[node]:
                pdom[node] = candidate
                changed = True
    ipdom = {}
    for node in nodes - {0}:
        strict = pdom[node] - {node}
        nearest = next(
            (
                candidate
                for candidate in strict
                if all(
                    other == candidate or other in pdom[candidate] for other in strict
                )
            ),
            None,
        )
        ipdom[node] = nearest

    loops = {}
    for tail, block in blocks.items():
        for head in block["successors"]:
            if head and head in dom[tail]:
                loop_nodes = {head, tail}
                pending = [tail] if tail != head else []
                while pending:
                    for previous in parents[pending.pop()]:
                        if previous not in loop_nodes:
                            loop_nodes.add(previous)
                            pending.append(previous)
                loop = loops.setdefault(
                    head, {"header": head, "nodes": set(), "latches": set()}
                )
                loop["nodes"].update(loop_nodes)
                loop["latches"].add(tail)
    for loop in loops.values():
        loop["exits"] = sorted(
            {
                target
                for node in loop["nodes"]
                for target in blocks[node]["successors"]
                if target not in loop["nodes"]
            }
        )
        loop["nodes"] = sorted(loop["nodes"])
        loop["latches"] = sorted(loop["latches"])

    return {
        "entry": entry,
        "blocks": blocks,
        "ipdom": ipdom,
        "dominators": {node: sorted(values) for node, values in dom.items()},
        "postdominators": {node: sorted(values) for node, values in pdom.items()},
        "loops": loops,
        "removed_unreachable": len(rows) - len(edges) - len(threaded),
        "threaded_jumps": len(threaded),
    }


def reducibility(cfg):
    """Identify cyclic SCCs with multiple external entry nodes."""
    blocks = cfg["blocks"]
    index = 0
    indexes, lowlinks = {}, {}
    stack, active, components = [], set(), []

    def visit(node):
        nonlocal index
        indexes[node] = lowlinks[node] = index
        index += 1
        stack.append(node)
        active.add(node)
        for following in blocks[node]["successors"]:
            if not following:
                continue
            if following not in indexes:
                visit(following)
                lowlinks[node] = min(lowlinks[node], lowlinks[following])
            elif following in active:
                lowlinks[node] = min(lowlinks[node], indexes[following])
        if lowlinks[node] == indexes[node]:
            component = set()
            while True:
                following = stack.pop()
                active.remove(following)
                component.add(following)
                if following == node:
                    break
            components.append(component)

    if cfg["entry"]:
        visit(cfg["entry"])
    irreducible = []
    for component in components:
        if len(component) == 1:
            node = next(iter(component))
            if node not in blocks[node]["successors"]:
                continue
        entries = {
            node
            for node in component
            if node == cfg["entry"]
            or any(parent not in component for parent in blocks[node]["predecessors"])
        }
        if len(entries) > 1:
            irreducible.append({"nodes": sorted(component), "entries": sorted(entries)})
    return irreducible


def main():
    import argparse

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    document = json.loads(args.input.read_text(encoding="utf-8"))
    result = {
        str(function["id"]): build_cfg(
            function, document.get("operands_normalized", False)
        )
        for function in document["functions"]
        if not function.get("native")
    }
    args.output.write_text(json.dumps(result, indent=2), encoding="utf-8")
    for ident, cfg in result.items():
        print(ident, len(cfg["blocks"]), "blocks", len(cfg["loops"]), "loops")


if __name__ == "__main__":
    main()
