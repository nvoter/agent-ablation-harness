"""Prepare and evaluate leave-one-out relevance judgments for the agent corpus."""

import argparse
import csv
import hashlib
import json
import math
from pathlib import Path
import statistics
import subprocess


HARNESS_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_RUN = HARNESS_ROOT / "runs/gpt54nano-agent-unbounded-subset100"
PROTOCOL = "unbounded-agent-v1"
PAIR_FIELDS = ("query_id", "candidate_id", "query_class", "candidate_class", "relevance")
QUERY_FIELDS = ("task_id", "task_description", "original_code", "diff", "changed_methods", "call_context")
CORPUS_INDEX_FIELDS = ("record_id", "protocol", "bytecode_features", *QUERY_FIELDS)


def iter_jsonl(path):
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            if line.strip():
                yield json.loads(line)


def write_json(path, value):
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(value, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    temporary.replace(path)


def input_hashes(run):
    result = {}
    for name in ("memory_corpus.jsonl", "samples.jsonl", "samples.jsonl.config.json"):
        digest = hashlib.sha256()
        with (run / name).open("rb") as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                digest.update(chunk)
        result[name] = digest.hexdigest()
    return result


def load_inputs(run, *, detailed_record_id=None):
    # Full build/test diagnostics can be gigabytes. Keep just the index fields
    # and, when reviewing one pair, the requested candidate's diagnostics.
    corpus = [row if row["record_id"] == detailed_record_id else {key: row[key] for key in CORPUS_INDEX_FIELDS}
              for row in iter_jsonl(run / "memory_corpus.jsonl")]
    samples = list(iter_jsonl(run / "samples.jsonl"))
    config = json.loads((run / "samples.jsonl.config.json").read_text(encoding="utf-8"))["config"]
    ids = config["task_ids"]
    if len(ids) != 100 or len(set(ids)) != 100 or [row["task_id"] for row in corpus] != ids or [row["task_id"] for row in samples] != ids:
        raise ValueError("Expected 100 distinct corpus records and samples in manifest order")
    if config["protocol"] != PROTOCOL or any(row.get("protocol") != PROTOCOL for row in corpus + samples):
        raise ValueError("Expected the unbounded agent run")
    if [row["record_id"] for row in corpus] != [f"K{i:03d}" for i in range(1, 101)]:
        raise ValueError("Unexpected corpus record IDs")
    return corpus, samples


def query_for(record):
    return {
        "query_id": "Q" + record["record_id"][1:],
        "self_record_id": record["record_id"],
        **{key: record[key] for key in QUERY_FIELDS},
    }


def pairs_for(corpus):
    for query in corpus:
        query_id = "Q" + query["record_id"][1:]
        for candidate in corpus:
            if candidate["task_id"] != query["task_id"]:
                yield query_id, candidate["record_id"], query, candidate


def prepare(run):
    output = run / "annotation"
    corpus, _ = load_inputs(run)
    hashes = input_hashes(run)
    output.mkdir()
    with (output / "queries.jsonl").open("w", encoding="utf-8") as stream:
        for record in corpus:
            stream.write(json.dumps(query_for(record), ensure_ascii=False) + "\n")
    with (output / "relevance_judgments.csv").open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream)
        writer.writerow(PAIR_FIELDS)
        for query_id, candidate_id, query, candidate in pairs_for(corpus):
            writer.writerow((query_id, candidate_id, query["task_id"].rsplit("/", 1)[-1],
                             candidate["task_id"].rsplit("/", 1)[-1], ""))
    write_json(output / "manifest.json", {
        "protocol": PROTOCOL, "split": "leave-one-out", "queries": len(corpus),
        "candidates_per_query": len(corpus) - 1,
        "pairs": len(corpus) * (len(corpus) - 1),
        "queries_without_diff": [query_for(row)["query_id"] for row in corpus if not row["diff"]],
        "input_sha256": hashes,
    })
    print(f"Saved {len(corpus) * (len(corpus) - 1)} annotation pairs to {output}")


def review(run, query_id, candidate_id):
    corpus, _ = load_inputs(run, detailed_record_id=candidate_id)
    queries = {query["query_id"]: query for query in map(query_for, corpus)}
    candidates = {record["record_id"]: record for record in corpus}
    if query_id not in queries or candidate_id not in candidates or queries[query_id]["self_record_id"] == candidate_id:
        raise ValueError("Unknown query or candidate, or self-match")
    print(json.dumps({"query": queries[query_id], "candidate": candidates[candidate_id]}, ensure_ascii=False, indent=2))


def load_judgments(path, expected):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        header = stream.readline()
        stream.seek(0)
        rows = csv.DictReader(stream, delimiter=";" if ";" in header else ",")
        if not {"query_id", "candidate_id", "relevance"}.issubset(rows.fieldnames or []):
            raise ValueError("Judgments require query_id, candidate_id and relevance columns")
        labels = {}
        known = set()
        for row in rows:
            key = (row["query_id"], row["candidate_id"])
            if key not in expected or key in known:
                raise ValueError(f"Unexpected or duplicate judgment: {key}")
            known.add(key)
            value = (row["relevance"] or "").strip()
            if value:
                if value not in {"0", "1", "2"}:
                    raise ValueError(f"Relevance must be 0, 1 or 2 for {key}")
                labels[key] = int(value)
    if len(labels) != len(expected):
        raise ValueError(f"Complete judgments are required: {len(labels)}/{len(expected)} labeled pairs")
    return labels


def rank(corpus, samples):
    rows = []
    start, end = "```java\n", "\n```\n"
    for record, sample in zip(corpus, samples):
        completion = sample["completion"]
        if not completion.startswith(start) or not completion.endswith(end):
            raise ValueError(f"Unexpected completion format: {sample['task_id']}")
        row = {key: record[key] for key in ("record_id", "original_code", "changed_methods", "call_context", "bytecode_features")}
        rows.append({**row, "target": sample["target"], "proposed_code": completion[len(start):-len(end)]})
    result = subprocess.run(["node", str(HARNESS_ROOT / "bench/utils/rank_memory_pairs.cjs")],
                            input=json.dumps(rows), encoding="utf-8", stdout=subprocess.PIPE, check=True)
    return json.loads(result.stdout)


def dcg(grades):
    return sum((2 ** grade - 1) / math.log2(index + 2) for index, grade in enumerate(grades))


def evaluate(run, judgments, output):
    manifest = json.loads((run / "annotation/manifest.json").read_text(encoding="utf-8"))
    if manifest["input_sha256"] != input_hashes(run):
        raise ValueError("Corpus, samples or run configuration changed after preparing annotation")
    corpus, samples = load_inputs(run)
    expected = {(query, candidate) for query, candidate, _, _ in pairs_for(corpus)}
    labels = load_judgments(judgments, expected)
    by_query = {}
    for (query_id, candidate_id), grade in labels.items():
        by_query.setdefault(query_id, {})[candidate_id] = grade

    per_query = []
    for ranked in rank(corpus, samples):
        query_id = "Q" + ranked["record_id"][1:]
        grades = by_query[query_id]
        relevant = {candidate for candidate, grade in grades.items() if grade > 0}
        shortlist = ranked["bm25_top50"]
        ideal = dcg(sorted(grades.values(), reverse=True)[:3])
        row = {
            "query_id": query_id, **ranked, "relevant_count": len(relevant),
            "bm25_recall_at_50": len(relevant.intersection(shortlist)) / len(relevant) if relevant else None,
        }
        for name, top in (("bm25", shortlist[:3]), ("reranker", ranked["reranked_top3"])):
            row[f"{name}_precision_at_3"] = len(relevant.intersection(top)) / 3
            row[f"{name}_ndcg_at_3"] = dcg([grades[candidate] for candidate in top]) / ideal if ideal else None
        per_query.append(row)

    annotated = [row for row in per_query if row["relevant_count"]]
    metric_names = (
        "bm25_recall_at_50", "bm25_precision_at_3", "bm25_ndcg_at_3",
        "reranker_precision_at_3", "reranker_ndcg_at_3",
    )
    report = {
        "queries": len(per_query), "judgments": len(labels),
        "queries_without_relevant_candidates": len(per_query) - len(annotated),
        "queries_without_bm25_results": sum(not row["bm25_top50"] for row in per_query),
        "queries_without_diff": manifest["queries_without_diff"],
        "macro_over_queries_with_relevant_candidates": {
            name: statistics.mean(row[name] for row in annotated) if annotated else None for name in metric_names
        },
        "per_query": per_query,
    }
    write_json(output, report)
    print(f"Saved retrieval metrics to {output}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, default=DEFAULT_RUN)
    subcommands = parser.add_subparsers(dest="command", required=True)
    subcommands.add_parser("prepare")
    show = subcommands.add_parser("review")
    show.add_argument("query")
    show.add_argument("candidate")
    evaluation = subcommands.add_parser("evaluate")
    evaluation.add_argument("--judgments", type=Path)
    evaluation.add_argument("--output", type=Path)
    args = parser.parse_args()
    try:
        if args.command == "prepare":
            prepare(args.run)
        elif args.command == "review":
            review(args.run, args.query, args.candidate)
        else:
            annotation = args.run / "annotation"
            evaluate(args.run, args.judgments or annotation / "relevance_judgments.csv",
                     args.output or annotation / "retrieval_metrics.json")
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")


if __name__ == "__main__":
    main()
