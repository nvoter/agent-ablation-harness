"""Offline integration: real evaluator, fixture Maven runner, cache resume."""
import json
import os
from pathlib import Path
import shlex
import shutil
import subprocess
import sys
import tempfile
import unittest

BENCH = Path(__file__).resolve().parent
SOURCE = Path(os.environ.get('BENCH_JAVABENCH_ROOT', str(BENCH / 'JavaBench')))


class ScoringTests(unittest.TestCase):
    def test_real_evaluator_counts_skips_and_resumes_per_sample(self):
        with tempfile.TemporaryDirectory(prefix='bench-score-') as directory:
            root = Path(directory)
            jb = root / 'jb'
            jb.mkdir()
            shutil.copy2(SOURCE / 'evaluation.py', jb / 'evaluation.py')
            shutil.copytree(SOURCE / 'app', jb / 'app', ignore=shutil.ignore_patterns('__pycache__'))
            counter = root / 'maven-invocations'
            runner = ('#!/bin/sh\nprintf x >> ' + shlex.quote(str(counter)) + '\n'
                      'case "$*" in *test) mkdir -p target/surefire-reports\n'
                      'echo \'<testsuite tests="3" failures="0" errors="0" skipped="1"/>\' > target/surefire-reports/TEST-fixture.xml;; esac\n'
                      'echo BUILD SUCCESS\n')
            for suffix in ['', '-Solution']:
                project = jb / 'projects' / ('PA04' + suffix)
                target = project / 'src/main/java/demo/A.java'
                target.parent.mkdir(parents=True)
                body = 'return 1;' if suffix else '// TODO\nreturn 0;'
                target.write_text('package demo; public class A { public int f() { ' + body + ' } }')
                (project / 'pom.xml').write_text('<project/>')
                (project / 'mvnw').write_text(runner)
                (project / 'mvnw').chmod(0o755)
            good = dict(task_id='PA04/demo/A.java', target='demo/A.java',
                        completion='```java\npublic class A { public int f() { return 2; } }\n```')
            todo = dict(good, completion='```java\npublic class A { public int f() { // TODO\nreturn 0; } }\n```')
            samples = root / 'samples.jsonl'
            samples.write_text(json.dumps(good) + '\n' + json.dumps(todo) + '\n')
            output = root / 'score.json'
            command = [sys.executable, str(BENCH / 'score-samples.py'), '--root', str(jb),
                       '--samples', str(samples), '--output', str(output)]
            subprocess.run(command, check=True, capture_output=True, text=True)
            scores = json.loads(output.read_text())
            self.assertEqual(len(scores), 2)
            self.assertEqual(scores[0]['test_result'], [2, 2])
            self.assertEqual(scores[0]['skipped_tests'], 1)
            self.assertEqual(scores[0]['compile_returncodes'], [0])
            self.assertTrue(scores[0]['test_success'])
            self.assertFalse(scores[0]['has_todo'])
            self.assertTrue(scores[1]['has_todo'])
            self.assertTrue(all(Path(row['log_path']).is_file() for row in scores))
            before = counter.read_bytes()
            subprocess.run(command, check=True, capture_output=True, text=True)
            self.assertEqual(counter.read_bytes(), before, 'Cached answers must not be rebuilt')


if __name__ == '__main__':
    unittest.main()
