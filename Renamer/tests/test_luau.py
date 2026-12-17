import unittest
from renamer.variable_renamer import rename_source
from renamer.lexer import tokenize


class LuauTests(unittest.TestCase):
    def test_type_annotations_are_preserved(self):
        src = "local L0_1: string = 'ok'\nlocal L1_1: number = 4\nprint(L0_1, L1_1)\n"
        result = rename_source(src)
        self.assertEqual(result.source, src)
        self.assertEqual([s.inferred_type for s in result.analysis.symbols], ["String", "Number"])

    def test_type_alias_and_exported_type_are_not_value_names(self):
        src = "export type User<T> = { name: T }\nlocal L0_1: User<string> = {name = 'a'}\n"
        result = rename_source(src)
        self.assertTrue(result.source.startswith("export type User<T> = { name: T }"))
        self.assertIn("local User: User<string>", result.source)
        self.assertEqual(result.analysis.symbols[0].inferred_type, "Table")
        self.assertIn("User", result.analysis.type_aliases)

    def test_generic_function_and_all_invocations_are_renamed(self):
        src = "local function L0_1<T>(arg: T): T\n return arg\nend\nlocal value = L0_1(3)\n"
        result = rename_source(src)
        self.assertTrue(result.validated)
        self.assertIn("local function Helper<T>(arg: T): T", result.source)
        self.assertIn("local value = Helper(3)", result.source)
        self.assertIn("return arg", result.source)
        function, parameter, _ = result.analysis.symbols
        self.assertEqual(function.type_parameters, ["T"])
        self.assertEqual(parameter.declared_type, "T")

    def test_compound_assignment_and_type_cast(self):
        src = "local L0_1: number = 1\nL0_1 += 2\nlocal L1_1 = L0_1 :: number\n"
        result = rename_source(src)
        self.assertEqual(result.source, src)
        self.assertEqual(result.analysis.symbols[0].inferred_type, "Number")
        self.assertEqual(result.analysis.symbols[0].semantic_confidence, "low")

    def test_typeof_keeps_referenced_local_name_stable(self):
        src = "local L0_1 = game.Players.LocalPlayer\nlocal L1_1: typeof(L0_1) = L0_1\nprint(L1_1)\n"
        result = rename_source(src)
        self.assertIn("local L0_1 = game.Players.LocalPlayer", result.source)
        self.assertIn("typeof(L0_1)", result.source)
        self.assertTrue(any(s.original_name == "L0_1" and s.protected_by_type for s in result.analysis.symbols))

    def test_backtick_interpolation_expression_is_bound(self):
        src = "local L0_1 = 'world'\nlocal L1_1 = `hello {L0_1}`\nprint(L1_1)\n"
        result = rename_source(src)
        self.assertEqual(result.source, src)
        self.assertIn(result.analysis.reference_tokens[next(t.start for t in result.analysis.tokens if t.value == "L0_1" and t.start > 30)].original_name, {"L0_1"})

    def test_explicit_roblox_type_supports_confident_semantic_name(self):
        src = "local L0_1: Player = resolvePlayer()\nprint(L0_1)\n"
        result = rename_source(src)
        self.assertIn("local Player: Player = resolvePlayer()", result.source)
        self.assertIn("print(Player)", result.source)

    def test_luau_generic_identity_infers_call_result_type(self):
        src = 'local function identity<T>(value: T): T return value end\nlocal L0_1 = identity("hello")\n'
        result = rename_source(src)
        self.assertEqual(result.analysis.symbols[-1].inferred_type, "String")
        self.assertIn('local L0_1 = identity("hello")', result.source)

    def test_function_return_annotation_flows_to_call_site(self):
        src = "local function getPlayer(): Player return game.Players.LocalPlayer end\nlocal L0_1 = getPlayer()\n"
        result = rename_source(src)
        self.assertEqual(result.analysis.symbols[-1].inferred_type, "RobloxPlayer")
        self.assertIn("local Player = getPlayer()", result.source)

    def test_anonymous_function_return_annotation_flows_to_call_site(self):
        src = "local getPlayer = function(): Player return game.Players.LocalPlayer end\nlocal L0_1 = getPlayer()\n"
        result = rename_source(src)
        function_value, result_value = result.analysis.symbols
        self.assertTrue(function_value.function_like)
        self.assertEqual(result_value.inferred_type, "RobloxPlayer")
        self.assertIn("local getPlayer = function()", result.source)
        self.assertIn("local Player = getPlayer()", result.source)

    def test_roblox_api_properties_and_string_table_keys(self):
        src = 'local L0_1 = game.Players.LocalPlayer\nlocal L1_1 = L0_1.Health\nlocal L2_1 = {UserId = L0_1.UserId, Name = L0_1.Name, ["Name"] = "key", ["literal.key"] = "value"}\nprint(L1_1, L2_1)\n'
        result = rename_source(src)
        self.assertIn("local LocalPlayer = game.Players.LocalPlayer", result.source)
        self.assertIn("local Health = LocalPlayer.Health", result.source)
        self.assertIn('local PlayerData = {UserId = LocalPlayer.UserId, Name = LocalPlayer.Name, ["Name"] = "key", ["literal.key"] = "value"}', result.source)
        self.assertNotIn('["PlayerData"]', result.source)

    def test_lexer_handles_luau_attributes_and_varargs(self):
        values = [t.value for t in tokenize("@native local function f(...: any) return ... end")]
        self.assertIn("@", values)
        self.assertIn("...", values)
        self.assertIn("native", values)


if __name__ == "__main__":
    unittest.main()
