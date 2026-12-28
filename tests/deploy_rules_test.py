import importlib.util
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('deploy_rules', 'tools/deploy_rules.py')
rules = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rules)


class RulesDeployTest(unittest.TestCase):
    def test_unchanged_rules_do_not_create_a_release(self):
        with patch.object(rules, 'request', side_effect=[{'rulesetName': 'projects/p/rulesets/old'}, {'source': {'files': [{'content': 'same'}]}}]) as call:
            self.assertFalse(rules.deploy('p', 'token', 'same'))
            self.assertEqual(call.call_count, 2)

    def test_accepted_tag_ids_cannot_be_removed(self):
        live = "function tagIds() { return ['dark', 'funk']; }"
        new = "function tagIds() { return ['dark']; }"
        with patch.object(rules, 'request', side_effect=[{'rulesetName': 'projects/p/rulesets/old'}, {'source': {'files': [{'content': live}]}}]) as call:
            with self.assertRaisesRegex(SystemExit, 'remove tag IDs'):
                rules.deploy('p', 'token', new)
            self.assertEqual(call.call_count, 2)

    def test_compile_failure_never_changes_release(self):
        with patch.object(rules, 'request', side_effect=[None, {'issues': [{'severity': 'ERROR', 'description': 'bad rules'}]}]) as call:
            with self.assertRaisesRegex(SystemExit, 'bad rules'):
                rules.deploy('p', 'token', 'new')
            self.assertEqual(call.call_count, 2)

    def test_dry_run_never_changes_release(self):
        with patch.object(rules, 'request', side_effect=[None, {}]) as call:
            self.assertFalse(rules.deploy('p', 'token', 'new', dry_run=True))
            self.assertEqual(call.call_count, 2)

    def test_new_ruleset_is_created_before_atomic_switch(self):
        replies = [{'rulesetName': 'projects/p/rulesets/old'}, {'source': {'files': [{'content': 'old'}]}}, {}, {'name': 'projects/p/rulesets/new'}, {}]
        with patch.object(rules, 'request', side_effect=replies) as call:
            self.assertTrue(rules.deploy('p', 'token', 'new'))
            self.assertEqual([c.args[0] for c in call.call_args_list], ['GET', 'GET', 'POST', 'POST', 'PATCH'])
            self.assertEqual(call.call_args.args[3]['release']['rulesetName'], 'projects/p/rulesets/new')

    def test_missing_release_is_created_after_ruleset(self):
        with patch.object(rules, 'request', side_effect=[None, {}, {'name': 'projects/p/rulesets/new'}, {}]) as call:
            self.assertTrue(rules.deploy('p', 'token', 'new'))
            self.assertTrue(call.call_args.args[1].endswith('/releases'))


if __name__ == '__main__':
    unittest.main()
