import unittest

from deobfhercules import _has_invalid_assignment_lhs, _select_vm_candidate


class CandidateQualityTests(unittest.TestCase):
    def test_rejects_property_write_through_fresh_empty_table(self):
        self.assertTrue(_has_invalid_assignment_lhs('{}["Title"] = "Broken"'))
        self.assertFalse(_has_invalid_assignment_lhs('local options = {}'))
        self.assertFalse(_has_invalid_assignment_lhs('options["Title"] = "Valid target"'))

    def test_prefers_the_only_candidate_without_known_invalid_assignment_targets(self):
        v1 = '{}["Title"] = "Broken"'
        v2 = 'local title = "Readable"'
        self.assertEqual(_select_vm_candidate(v1, v2, 100, 10), (v2, 'v2 primary'))
        self.assertEqual(_select_vm_candidate(v2, v1, 10, 100), (v2, 'v1 fallback'))

    def test_retains_the_higher_scoring_text_as_inspection_only_when_both_are_invalid(self):
        v1, v2 = '{}["Title"] = "v1"', 'makeTable() = "v2"'
        self.assertEqual(_select_vm_candidate(v1, v2, 100, 101), (v2, 'v2 inspection candidate'))
        self.assertEqual(_select_vm_candidate(v1, v2, 101, 100), (v1, 'v1 inspection candidate'))

    def test_existing_candidate_score_tie_break_still_prefers_v2(self):
        self.assertEqual(_select_vm_candidate('local x = 1', 'local y = 2', 10, 10),
                         ('local y = 2', 'v2 primary'))


if __name__ == '__main__':
    unittest.main()
