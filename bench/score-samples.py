"""Resumable per-sample scoring using the validated JavaBench evaluator."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--root', type=Path, required=True)
    parser.add_argument('--samples', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    args.root = args.root.resolve()
    args.samples = args.samples.resolve()
    args.output = args.output.resolve()
    rows = [json.loads(line) for line in args.samples.read_text().splitlines() if line.strip()]
    cache = args.output.parent / 'score-tasks'
    cache.mkdir(parents=True, exist_ok=True)
    evaluator_files = ['evaluation.py', 'app/test_env.py', 'app/schema/schemas.py',
                       'app/static_analyzer/class_compose_tool.py', 'app/util/io.py']
    digest = hashlib.sha256()
    for name in evaluator_files:
        digest.update((args.root / name).read_bytes())
    scores = []
    env = dict(os.environ)
    env['PYTHONPATH'] = str(Path(__file__).parent / 'pystubs') + os.pathsep + env.get('PYTHONPATH', '')
    for index, row in enumerate(rows):
        key = hashlib.sha256(json.dumps(row, sort_keys=True).encode() + digest.digest()).hexdigest()
        result_file = cache / (key + '.json')
        print(f"Scoring {index + 1}/{len(rows)}: {row['task_id']}", flush=True)
        if not result_file.exists():
            sample_file = cache / (key + '.jsonl')
            sample_file.write_text(json.dumps(row) + '\n')
            subprocess.run([sys.executable, 'evaluation.py', 'class-wise', str(sample_file),
                            '--output', str(result_file)], cwd=args.root, env=env, check=True)
        result = json.loads(result_file.read_text())
        if len(result) != 1 or result[0]['task_id'] != row['task_id']:
            raise ValueError(f'Invalid score cache: {result_file}')
        scores.append(result[0])
        tmp = args.output.with_suffix('.json.tmp')
        tmp.write_text(json.dumps(scores, indent=2) + '\n')
        tmp.replace(args.output)


if __name__ == '__main__':
    main()
