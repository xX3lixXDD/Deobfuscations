"""Confidence-based semantic naming hints; uncertain symbols remain untouched."""
from __future__ import annotations
from dataclasses import dataclass
from . import roblox_api
from .dataflow import _service_literal, property_after
from .model import Analysis, Symbol, Token


@dataclass(frozen=True)
class NameProposal:
    name: str
    confidence: str
    signals: tuple[str, ...]
    role: str | None = None


def _base_symbol(analysis: Analysis, symbol: Symbol) -> Symbol | None:
    tokens = symbol.initial_tokens
    prop_idx = None
    for i in range(len(tokens) - 1, 0, -1):
        if tokens[i - 1].value in {".", ":", "?."} and tokens[i].kind == "IDENT":
            prop_idx = i
            break
    if prop_idx is None:
        return None
    for token in reversed(tokens[:prop_idx - 1]):
        found = analysis.reference_tokens.get(token.start)
        if found:
            return found
    return None


def _is_obfuscated(name: str) -> bool:
    if name.startswith(("L", "A")) and "_" in name:
        left, right = name[1:].split("_", 1)
        return bool(left and right and left.isdigit() and right.isdigit())
    if name.startswith("var_"):
        return name[4:].isdigit()
    if name.startswith("v") and name[1:].isdigit():
        return True
    return False


def _type_head(type_text: str) -> str | None:
    for part in type_text.split():
        if part and part not in {"(", ")", "<", ">", "?", "...", "|", "&", ","}:
            return part
    return None


def _explicit_type_name(analysis: Analysis, symbol: Symbol) -> str | None:
    name = _type_head(symbol.declared_type)
    if not name or name in {"string", "number", "boolean", "nil", "any", "unknown", "T", "K", "V"}:
        return None
    if name in analysis.type_aliases or name in {"Player", "Instance", "Model", "BasePart", "Part", "Humanoid", "Folder", "Tool", "Vector3", "Vector2", "CFrame", "Color3", "UDim2"}:
        return name
    return None


def _table_keys(symbol: Symbol) -> set[str]:
    tokens = symbol.initial_tokens
    keys: set[str] = set()
    depth = 0
    for idx, token in enumerate(tokens):
        if token.value == "{":
            depth += 1
        elif token.value == "}":
            depth = max(0, depth - 1)
        elif depth and token.kind == "IDENT" and idx + 1 < len(tokens) and tokens[idx + 1].value == "=" and (idx == 0 or tokens[idx - 1].value in {"{", ","}):
            keys.add(token.value)
    return keys


def _increment_signal(symbol: Symbol) -> bool:
    values = [token.value for token in symbol.initial_tokens]
    if symbol.inferred_type != "Number" or not symbol.operator_uses.intersection({"+=", "-="}):
        return False
    return symbol.update_by_one or symbol.returned or bool(symbol.operator_uses.intersection({"<", ">", "<=", ">="}))


def _proposal(analysis: Analysis, symbol: Symbol,
              tokens_override: list[Token] | None = None) -> NameProposal | None:
    groups = symbol.assignment_tokens or ([symbol.initial_tokens] if symbol.initial_tokens else [])
    if tokens_override is None and symbol.flow_conflicted:
        return None
    if tokens_override is None:
        if len(groups) > 1:
            proposals = [
                _proposal(analysis, symbol, tokens_override=group)
                for group in groups if group
            ]
            proposals = [proposal for proposal in proposals if proposal is not None]
            names = {proposal.name for proposal in proposals}
            if len(names) > 1:
                # A reused register has acquired incompatible roles. Preserve it.
                return None
            if proposals:
                return max(proposals, key=lambda proposal: {"high": 2, "medium": 1, "low": 0}.get(proposal.confidence, 0))
            return None
    tokens = tokens_override if tokens_override is not None else (groups[0] if groups else symbol.initial_tokens)
    service = _service_literal(tokens)
    if service in roblox_api.SERVICE_NAMES:
        return NameProposal(roblox_api.SERVICE_NAMES[service], "high", ("exact-GetService-literal",), "Roblox service")

    if tokens and tokens[0].value == "{":
        keys = _table_keys(symbol)
        player_fields = keys.intersection({"UserId", "Name", "Character", "Team", "Humanoid", "DisplayName"})
        if len(player_fields) >= 2:
            return NameProposal("PlayerData", "high", ("table-literal", "multiple-player-fields"), "player data")

    prop = property_after(tokens)
    base = _base_symbol(analysis, symbol)
    if prop in roblox_api.SERVICE_NAMES and tokens and tokens[0].value in {"game", "workspace"}:
        return NameProposal(roblox_api.SERVICE_NAMES[prop], "high", ("known-Roblox-service-property",), "Roblox service")
    if prop in roblox_api.INSTANCE_PROPERTIES and prop not in roblox_api.SERVICE_METHODS:
        if prop == "Name" and base and (base.inferred_type == "RobloxPlayer" or "player" in base.original_name.lower() or (base.suggested_name and "Player" in base.suggested_name)):
            return NameProposal("PlayerName", "high", ("Roblox-player-base", "Name-property"), "player name")
        return NameProposal(prop, "high", ("known-Roblox-property",), "Roblox property")

    if len(tokens) == 1 and tokens[0].value in roblox_api.ROOTS:
        name = "Workspace" if tokens[0].value == "workspace" else "Game" if tokens[0].value == "game" else "Script"
        return NameProposal(name, "high", ("known-Roblox-root",), "Roblox root")

    explicit_type = _explicit_type_name(analysis, symbol)
    if explicit_type:
        return NameProposal(explicit_type, "high", ("explicit-Luau-type",), "annotated value")

    if tokens and tokens[0].kind == "IDENT":
        returned_by = analysis.reference_tokens.get(tokens[0].start)
        if returned_by and (returned_by.kind == "local-function" or returned_by.function_like) and returned_by.return_type:
            returned_type = _type_head(returned_by.return_type)
            if returned_type and returned_type not in {"string", "number", "boolean", "nil", "any", "unknown", "T", "K", "V", "("}:
                return NameProposal(returned_type, "high", ("function-call", "explicit-return-type"), "typed result")

    if (symbol.kind == "local-function" or symbol.function_like) and symbol.return_type:
        return_type = _type_head(symbol.return_type)
        if return_type and return_type not in {"string", "number", "boolean", "nil", "any", "unknown", "T", "K", "V"}:
            base_name = return_type[0].upper() + return_type[1:]
            return NameProposal("Get" + base_name, "high", ("explicit-function-return-type",), "typed function")

    # Even when a local callable has no useful return annotation, replacing
    # an unmistakable register-style binding with a neutral role name makes
    # both its declaration and every resolved invocation readable. This does
    # not infer a behavioral name; global functions remain out of scope.
    if (symbol.kind == "local-function" or symbol.function_like) and _is_obfuscated(symbol.original_name):
        return NameProposal("Helper", "medium", ("obfuscated-callable-binding", "function-value"), "local callable")

    if len(tokens) == 1 and tokens[0].kind == "IDENT":
        source = analysis.reference_tokens.get(tokens[0].start)
        if source and source.suggested_name and source.semantic_confidence == "high":
            return NameProposal(source.suggested_name, "high", ("alias-of-high-confidence-symbol",), "alias")

    keys = _table_keys(symbol)
    player_fields = keys.intersection({"UserId", "Name", "Character", "Team", "Humanoid", "DisplayName"})
    if symbol.inferred_type == "Table" and len(player_fields) >= 2:
        return NameProposal("PlayerData", "high", ("table-literal", "multiple-player-fields"), "player data")

    signals: list[str] = []
    role: str | None = None
    proposed: str | None = None
    if symbol.inferred_type == "Number" and _increment_signal(symbol):
        proposed = "Count"
        role = "counter"
        signals.extend(("numeric-value", "increment-or-decrement-update"))
        if symbol.returned:
            signals.append("returned-value")
        if symbol.operator_uses.intersection({"<", ">", "<=", ">="}):
            signals.append("numeric-comparison")
    elif symbol.inferred_type == "String" and ".." in symbol.operator_uses:
        proposed = "Text"
        role = "text"
        signals.extend(("string-value", "concatenation-use"))
        if symbol.returned:
            signals.append("returned-value")
    elif symbol.inferred_type == "Boolean" and symbol.read_count and symbol.operator_uses.intersection({"and", "or", "not"}):
        proposed = "Flag"
        role = "boolean flag"
        signals.extend(("boolean-value", "logical-use"))
    elif symbol.inferred_type == "Table" and keys:
        proposed = "Data"
        role = "table data"
        signals.extend(("table-literal", "named-table-fields"))

    if proposed and len(set(signals)) >= 2:
        confidence = "high" if len(set(signals)) >= 3 and ("returned-value" in signals or "numeric-comparison" in signals) else "medium"
        return NameProposal(proposed, confidence, tuple(dict.fromkeys(signals)), role)
    return None


def propose_name(analysis: Analysis, symbol: Symbol, ordinal: int = 0) -> NameProposal | None:
    """Return a supported proposal, or None when evidence is inadequate."""
    return _proposal(analysis, symbol)


def assign_semantic_names(analysis: Analysis, rename_all: bool = False) -> None:
    del rename_all  # Rename policy belongs to collision handling; keep API compatibility.
    for symbol in sorted(analysis.symbols, key=lambda item: item.token.start):
        proposal = propose_name(analysis, symbol)
        symbol.suggested_name = None
        symbol.semantic_confidence = "low"
        symbol.semantic_signals = []
        symbol.role_hint = None
        if proposal is None:
            continue
        symbol.semantic_confidence = proposal.confidence
        symbol.semantic_signals = list(proposal.signals)
        symbol.role_hint = proposal.role
        if symbol.protected_by_type:
            continue
        if proposal.confidence == "high":
            symbol.suggested_name = proposal.name
        elif proposal.confidence == "medium" and _is_obfuscated(symbol.original_name) and len(set(proposal.signals)) >= 2:
            symbol.suggested_name = proposal.name
