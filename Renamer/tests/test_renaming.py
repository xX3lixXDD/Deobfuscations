import unittest
from renamer.variable_renamer import rename_source


class RenamingTests(unittest.TestCase):
    def test_roblox_service_chain(self):
        src = 'local L0_1 = game:GetService("Players")\nlocal L1_1 = L0_1.LocalPlayer\nlocal L2_1 = L1_1.Name\nprint(L2_1)\n'
        result = rename_source(src)
        self.assertIn('local Players = game:GetService("Players")', result.source)
        self.assertIn("local LocalPlayer = Players.LocalPlayer", result.source)
        self.assertIn("local PlayerName = LocalPlayer.Name", result.source)
        self.assertIn("print(PlayerName)", result.source)
        self.assertEqual([s.semantic_confidence for s in result.analysis.symbols], ["high"] * 3)

    def test_name_collision_uses_suffix(self):
        src = "local Players = {}\nlocal L0_1 = game:GetService('Players')\nprint(Players, L0_1)\n"
        result = rename_source(src)
        self.assertIn("local Players_2 = game:GetService('Players')", result.source)

    def test_low_confidence_preserves_original_and_never_uses_unknown_fallback(self):
        src = "local v1 = mysteryCall()\nprint(v1)\n"
        result = rename_source(src)
        self.assertEqual(result.source, src)
        self.assertFalse(result.renames)
        self.assertEqual(result.analysis.symbols[0].semantic_confidence, "low")
        self.assertNotIn("UnknownVariable", result.source)

    def test_medium_confidence_obfuscated_counter_uses_multiple_signals(self):
        src = "local L0_1 = 0\nL0_1 += 1\nprint(L0_1)\n"
        result = rename_source(src)
        symbol = result.analysis.symbols[0]
        self.assertIn("local Count = 0", result.source)
        self.assertIn("Count += 1", result.source)
        self.assertEqual(symbol.semantic_confidence, "medium")
        self.assertGreaterEqual(len(set(symbol.semantic_signals)), 2)
        self.assertEqual(symbol.role_hint, "counter")

    def test_strings_and_comments_are_byte_preserved_when_name_is_uncertain(self):
        src = "-- v1 comment\nlocal v1 = 'v1 string' -- trailing v1\nprint(v1)\n"
        result = rename_source(src)
        self.assertEqual(result.source, src)
        self.assertIn("-- v1 comment", result.source)
        self.assertIn("'v1 string'", result.source)
        self.assertIn("-- trailing v1", result.source)

    def test_preserve_names_disables_changes(self):
        src = 'local L0_1 = game:GetService("Players")\nprint(L0_1)\n'
        result = rename_source(src, preserve_names=True)
        self.assertEqual(result.source, src)
        self.assertFalse(result.renames)

    def test_rename_all_preserves_meaningful_function_and_parameter_names(self):
        src = "local function calculate(player: Player)\n return player.Health\nend\n"
        result = rename_source(src, rename_all=True)
        self.assertEqual(result.source, src)
        self.assertEqual(result.analysis.symbols[0].original_name, "calculate")
        self.assertEqual(result.analysis.symbols[1].original_name, "player")

    def test_rename_all_does_not_treat_short_parameter_as_obfuscated(self):
        src = "local function inspect(x: Player) return x.Health end\n"
        result = rename_source(src, rename_all=True)
        self.assertEqual(result.source, src)

    def test_rename_all_still_renames_confident_generic_local(self):
        src = "local tmp = game.Players.LocalPlayer\nprint(tmp)\n"
        result = rename_source(src, rename_all=True)
        self.assertIn("local LocalPlayer = game.Players.LocalPlayer", result.source)
        self.assertIn("print(LocalPlayer)", result.source)

    def test_obfuscated_typed_parameter_can_be_renamed(self):
        src = "local function inspect(L0_1: Player) return L0_1.Health end\n"
        result = rename_source(src)
        self.assertIn("function inspect(Player: Player)", result.source)

    def test_obfuscated_local_function_and_its_call_sites_are_renamed_together(self):
        src = "local function v123() return true end\nlocal result = v123()\nreturn result\n"
        result = rename_source(src)
        self.assertTrue(result.validated)
        self.assertIn("local function Helper()", result.source)
        self.assertIn("local result = Helper()", result.source)
        self.assertEqual(set(result.renames.values()), {"Helper"})
        self.assertEqual(len(result.renames), 2, "the declaration and invocation both need the same binding rename")

    def test_function_valued_local_and_invocations_are_renamed_together(self):
        src = "local v21 = function() return true end\nreturn v21()\n"
        result = rename_source(src)
        self.assertTrue(result.validated)
        self.assertIn("local Helper = function()", result.source)
        self.assertIn("return Helper()", result.source)

    def test_global_function_names_are_not_guessed_or_renamed(self):
        src = "function v123() return true end\nreturn v123()\n"
        result = rename_source(src)
        self.assertEqual(result.source, src)
        self.assertFalse(result.renames)


if __name__ == "__main__":
    unittest.main()
