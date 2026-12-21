import importlib.util
import io
import shutil
import subprocess
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('check_commits', ROOT / 'tools/check_commits.py')
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class CommitMessageTest(unittest.TestCase):
    def test_valid_subjects_and_free_form_bodies(self):
        for message in ('feat: add playback', 'fix(player): prevent a click', 'feat(api)!: change API',
                        'ci: test\n\nBREAKING CHANGE: old API removed', 'chore(release): v0.1.0',
                        'docs(scope/with spaces): clarify notes', 'fix: ääni'):
            with self.subTest(message=message):
                self.assertTrue(checker.valid(message))

    def test_invalid_subjects(self):
        for message in ('', 'Add playback', 'Merge pull request #1', 'Feat: upper case', 'fix:add',
                        'fix: ', 'fix:  text', 'fix(): empty scope', 'fix(foo(bar)): nested',
                        'fix\n: missing subject', 'fix: \nbody'):
            with self.subTest(message=message):
                self.assertFalse(checker.valid(message))

    def test_local_hook_and_workflows_use_the_same_checker(self):
        self.assertIn('python3 tools/check_commits.py --file', (ROOT / '.pre-commit-config.yaml').read_text())
        self.assertIn('python3 tools/check_commits.py --range', (ROOT / '.github/workflows/conventional-commits.yml').read_text())
        workflow = (ROOT / '.github/workflows/site.yml').read_text()
        self.assertIn('tools/check_release_commits.sh', workflow)
        self.assertLess(workflow.index('Check unreleased commit messages'), workflow.index('Prepare production release'))

    def test_deployment_gate_checks_all_unreleased_commits(self):
        with tempfile.TemporaryDirectory() as folder:
            def git(*args):
                return subprocess.check_output(['git', *args], cwd=folder, text=True, stderr=subprocess.DEVNULL).strip()
            git('init', '-b', 'main')
            git('config', 'user.name', 'Test')
            git('config', 'user.email', 'test@example.invalid')
            git('config', 'commit.gpgsign', 'false')
            git('config', 'core.hooksPath', '/dev/null')
            git('commit', '--allow-empty', '-m', 'Legacy subject')
            base = git('rev-parse', 'HEAD')
            tools = Path(folder) / 'tools'
            tools.mkdir()
            for file in ('check_commits.py', 'check_release_commits.sh'):
                shutil.copy2(ROOT / 'tools' / file, tools / file)
            lib = Path(folder) / '.release-scripts/lib'
            lib.mkdir(parents=True)
            shutil.copy2(ROOT / '.release-scripts/lib/version.sh', lib / 'version.sh')
            (Path(folder) / '.release.env').write_text(f"RELEASE_TAG_PREFIX='v'\nCOMMIT_POLICY_BASE='{base}'\n")
            git('add', '.')
            git('commit', '-m', 'ci: enable release checks')
            good = git('rev-parse', 'HEAD')
            command = ['bash', 'tools/check_release_commits.sh']
            self.assertEqual(subprocess.run(command, cwd=folder).returncode, 0)
            git('commit', '--allow-empty', '-m', 'Unformatted subject')
            git('commit', '--allow-empty', '-m', 'docs: another change')
            self.assertEqual(subprocess.run(command, cwd=folder, stderr=subprocess.DEVNULL).returncode, 1)
            git('tag', 'v0.1.0', good)
            self.assertEqual(subprocess.run(command, cwd=folder, stderr=subprocess.DEVNULL).returncode, 1)
            git('reset', '--hard', good)
            self.assertEqual(subprocess.run(command, cwd=folder).returncode, 0)

    def test_range_checks_only_new_history(self):
        with tempfile.TemporaryDirectory() as folder:
            def git(*args):
                return subprocess.check_output(['git', *args], cwd=folder, text=True, stderr=subprocess.DEVNULL).strip()
            git('init', '-b', 'main')
            git('config', 'user.name', 'Test')
            git('config', 'user.email', 'test@example.invalid')
            git('config', 'commit.gpgsign', 'false')
            git('config', 'core.hooksPath', '/dev/null')
            git('commit', '--allow-empty', '-m', 'Legacy nonconventional subject')
            base = git('rev-parse', 'HEAD')
            git('commit', '--allow-empty', '-m', 'feat: add feature')
            head = git('rev-parse', 'HEAD')
            command = ['python3', str(ROOT / 'tools/check_commits.py'), '--range', base, head]
            self.assertEqual(subprocess.run(command, cwd=folder).returncode, 0)
            git('commit', '--allow-empty', '-m', 'Unformatted change')
            command[-1] = git('rev-parse', 'HEAD')
            self.assertEqual(subprocess.run(command, cwd=folder, stderr=subprocess.DEVNULL).returncode, 1)

    def test_only_the_existing_carplay_merge_is_exempt(self):
        existing = '1b59e262ede4795274a417dc2a97e6cc0c183a10'
        other = existing[:-1] + '1'
        subject = 'Merge pull request #3 from ventti/ventti/fix-carplay-playback'
        for commit, expected in ((existing, 0), (other, 1)):
            with self.subTest(commit=commit):
                with patch('sys.argv', ['check_commits.py', '--range', 'a' * 40, commit]), \
                        patch.object(checker.subprocess, 'check_output', side_effect=[commit, subject]), \
                        redirect_stderr(io.StringIO()):
                    self.assertEqual(checker.main(), expected)


if __name__ == '__main__':
    unittest.main()
