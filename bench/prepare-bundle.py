"""Create a portable harness + validated projects archive, without local secrets/caches."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile

EXCLUDED = {'.git', '.gradle', '.idea', '.venv', '__pycache__', 'node_modules',
            'target', 'build', 'out', 'experiments', 'runs', 'output', '.DS_Store', '.env'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--javabench-root', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    args = parser.parse_args()
    jb = args.javabench_root.resolve()
    bench = Path(__file__).resolve().parent
    subset = json.loads((jb / 'datasets/subset100.json').read_text())
    ids = subset['task_ids']
    assert len(ids) == 100 and len(set(ids)) == 100, 'Expected the fixed 100-task subset'
    gold = json.loads((jb / 'datasets/gold_validation.json').read_text())
    assert set(ids) <= set(gold['valid_task_ids']), 'Selected tasks must all be gold-valid'
    projects = sorted({task.split('/')[0] for task in ids})
    sources = []
    for source, relative in [(bench.parent / 'src', Path('src')), (bench, Path('bench')),
                             (jb / 'app', Path('bench/JavaBench/app'))]:
        for path in sorted(source.rglob('*')):
            rel = path.relative_to(source)
            if path.is_symlink() or not path.is_file() or set(rel.parts) & EXCLUDED or any(part.startswith(".backup-qwen-") for part in rel.parts):
                continue
            if source == bench and rel.parts[0] in {'JavaBench', 'results.json', 'report.md', 'report.csv'}:
                continue
            if source == bench and path.suffix in {'.log', '.gz', '.zip', '.pyc'}:
                continue
            sources.append((path, relative / rel))
    sources.append((jb / 'evaluation.py', Path('bench/JavaBench/evaluation.py')))
    sources.append((jb / 'datasets/gold_validation.json', Path('bench/JavaBench/datasets/gold_validation.json')))
    provenance = {}
    for project in projects:
        for suffix in ['', '-Solution']:
            directory = jb / 'projects' / (project + suffix)
            if not directory.is_dir():
                raise FileNotFoundError(directory)
            for path in sorted(directory.rglob('*')):
                rel = path.relative_to(directory)
                if path.is_symlink() or not path.is_file() or set(rel.parts) & EXCLUDED or any(part.startswith(".backup-qwen-") for part in rel.parts):
                    continue
                sources.append((path, Path('bench/JavaBench/projects') / directory.name / rel))
        directory = jb / 'projects' / (project + '-Solution')
        result = subprocess.run(['git', '-C', str(directory), 'rev-parse', 'HEAD'], capture_output=True, text=True)
        provenance[project] = result.stdout.strip() if result.returncode == 0 else None
    args.output.parent.mkdir(parents=True, exist_ok=True)
    hashes = {}
    def add_bytes(archive, name, data):
        info = tarfile.TarInfo('bench-qwen/' + str(name))
        info.size, info.mode = len(data), 0o644
        archive.addfile(info, io.BytesIO(data))
        hashes[str(name)] = hashlib.sha256(data).hexdigest()
    with tarfile.open(args.output, 'w:gz') as archive:
        for source, rel in sources:
            archive.add(source, arcname='bench-qwen/' + str(rel), recursive=False)
            hashes[str(rel)] = hashlib.sha256(source.read_bytes()).hexdigest()
        all_rows = [json.loads(line) for line in (jb / 'datasets/gold-valid/minimum-context.jsonl').read_text().splitlines() if line.strip()]
        for project in projects:
            rows = [row for row in all_rows if row['task_id'].startswith(project + '/')]
            rows = [row for row in rows if row['task_id'] in ids]
            assert {row['task_id'] for row in rows} == {task for task in ids if task.startswith(project + '/')}
            data = ''.join(json.dumps(row, ensure_ascii=False) + '\n' for row in rows).encode()
            add_bytes(archive, f'bench/JavaBench/datasets/minimum-context/data-{project}.jsonl', data)
        data = (json.dumps(subset, indent=2) + '\n').encode()
        add_bytes(archive, 'bench/JavaBench/datasets/subset100.json', data)
        add_bytes(archive, 'bundle-manifest.json', (json.dumps(dict(
            projects=provenance, task_count=len(ids), sha256=hashes), indent=2) + '\n').encode())
    print(f'Created {args.output.resolve()} ({args.output.stat().st_size / 1024**2:.1f} MiB): {len(ids)} tasks, projects {projects}')


if __name__ == '__main__':
    main()
