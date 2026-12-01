"""Create a conservative assistant annotation for the no-Checkstyle corpus.

The judgments implement the definition in instruction.md: a candidate is relevant
only when its code change or recorded outcome can help avoid a related functional
or compilation error in the query.  Shared repository, names, and style rules are
never sufficient evidence.
"""

import csv
import json
from collections import Counter
from pathlib import Path

from memory_benchmark import PAIR_FIELDS, load_inputs, pairs_for, write_json


# Every member pair in a group receives the stated grade in both directions.
# The group labels are deliberately sparse: all other pairs are annotated 0.
HIGH_GROUPS = {
    frozenset(("K007", "K029")): "same file-backed data-source properties, including nullable getters, setters, and validation",
    frozenset(("K019", "K059")): "the two Sentinel circuit-breaker factories build the same configuration and both expose the factory/type mismatch",
    frozenset(("K025", "K061")): "the builder constructs this property-source object; construction, nullability, and suffix handling transfer directly",
    frozenset(("K025", "K031", "K065")): "each change returns a nullable Nacos configuration value from a non-null contract; the NullAway diagnostic identifies the same prevention rule",
    frozenset(("K070", "K088")): "mutable and base Pair implement the same pair factories, accessors, and generic value contract",
    frozenset(("K072", "K085")): "AtomicSafeInitializer is a concrete builder-based implementation of AbstractConcurrentInitializer",
    frozenset(("K074", "K087")): "both changes implement Java Stream/Collector collection and joining behavior",
    frozenset(("K075", "K083")): "LongRange and IntegerRange have the same range factory and null-input contract",
    frozenset(("K077", "K089")): "MutableByte and MutableLong implement the same mutable-number operations and null checks",
    frozenset(("K080", "K086", "K093", "K095")): "the Failable functional interfaces use the same typed NOP singleton-cast pattern",
}

# Directed labels capture when a candidate supplies a correct implementation or
# a concrete diagnostic for a related query, but the reverse direction is weaker.
DIRECTED = {
    ("K001", "K053"): (2, "NacosServiceDiscovery implements the synchronous getInstances/getServices/probe operations wrapped by the reactive client"),
    ("K001", "K057"): (2, "ServiceCache provides the cached-service fallback used by the reactive client's error path"),
    ("K001", "K063"): (1, "both retrieve Nacos service state, but through different API layers"),
    ("K053", "K001"): (2, "the reactive wrapper shows how the same Nacos discovery calls are scheduled and recovered"),
    ("K053", "K057"): (1, "the cache is a related fallback for service discovery results"),
    ("K053", "K063"): (1, "both retrieve Nacos service instances but use different entry points"),
    ("K057", "K001"): (2, "the reactive client's successful fallback demonstrates the intended use of ServiceCache"),
    ("K057", "K053"): (1, "the service-discovery result is a related source for cached service data"),
    ("K057", "K063"): (1, "the endpoint and cache both represent discovery results, with limited transfer"),
    ("K063", "K053"): (2, "both implement Nacos instance lookup and empty-result handling using the same service manager"),
    ("K063", "K001"): (1, "the endpoint is related to the client's discovery operation but has a different response shape"),
    ("K063", "K057"): (1, "the endpoint's empty-instance handling is only partially transferable to the cache"),
    ("K008", "K002"): (2, "the passing SQLListExpr implementation gives the same AST-list ownership, clone, and replacement pattern needed by SQLOrderBy"),
    ("K002", "K008"): (1, "SQLOrderBy has a related AST-list implementation, but its compile failure is specific to a different node"),
    ("K008", "K014"): (2, "SQLOver shows the correct parent-linking use of SQLOrderBy in the same AST hierarchy"),
    ("K014", "K008"): (1, "SQLOrderBy is structurally related, but its reported symbol error does not directly resolve SQLOver"),
    ("K032", "K050"): (2, "PagerUtils directly rewrites SQLSelect query blocks and ordering; SQLSelect supplies the relevant ownership and mutation behavior"),
    ("K050", "K032"): (1, "PagerUtils exposes related SQLSelect transformations, but its test failure is not the same implementation path"),
    ("K050", "K066"): (1, "SQLInsertInto embeds SQLSelect and shares query ownership, with a limited direct transfer"),
    ("K066", "K050"): (1, "SQLSelect supplies the nested query model used by SQLInsertInto"),
    ("K044", "K046"): (2, "both SQL expression nodes implement field-based equals and hashCode"),
    ("K046", "K044"): (2, "both SQL expression nodes implement field-based equals and hashCode"),
    ("K056", "K044"): (2, "SQLExtractExpr provides a passing field-based equals/hashCode pattern that avoids the abstract-super call in SQLGroupingSetExpr"),
    ("K056", "K046"): (2, "SQLBinaryExpr provides a passing field-based equals/hashCode pattern that avoids the abstract-super call in SQLGroupingSetExpr"),
    ("K044", "K056"): (1, "the grouping-set compile diagnostic warns about a related equals/hashCode implementation pitfall"),
    ("K046", "K056"): (1, "the grouping-set compile diagnostic warns about a related equals/hashCode implementation pitfall"),
    ("K028", "K044"): (1, "both are SQL expression nodes with constructor, clone, equality, and hash behavior"),
    ("K028", "K046"): (1, "both are SQL expression nodes with constructor, clone, equality, and hash behavior"),
    ("K044", "K028"): (1, "both are SQL expression nodes with constructor, clone, equality, and hash behavior"),
    ("K046", "K028"): (1, "both are SQL expression nodes with constructor, clone, equality, and hash behavior"),
    ("K019", "K017"): (2, "SentinelConfigBuilder is the direct configuration builder consumed by this factory"),
    ("K059", "K017"): (2, "SentinelConfigBuilder is the direct configuration builder consumed by this factory"),
    ("K017", "K019"): (1, "the factory diagnostic shows how builder output is consumed, but it does not directly implement the builder"),
    ("K017", "K059"): (1, "the reactive factory shows related builder consumption, but not the builder implementation itself"),
    ("K019", "K051"): (2, "SentinelCircuitBreaker is the concrete object constructed by the factory"),
    ("K059", "K043"): (2, "ReactiveSentinelCircuitBreaker is the concrete object constructed by the reactive factory"),
    ("K051", "K019"): (1, "the concrete circuit breaker gives a related configuration contract for the factory"),
    ("K043", "K059"): (1, "the concrete reactive breaker gives a related configuration contract for the factory"),
    ("K025", "K047"): (1, "both construct Nacos-backed data sources from configuration properties"),
    ("K047", "K025"): (1, "both construct Nacos-backed data sources from configuration properties"),
    ("K031", "K047"): (1, "both changes implement nullable Nacos configuration-property accessors"),
    ("K047", "K031"): (1, "both changes implement nullable Nacos configuration-property accessors"),
    ("K078", "K080"): (1, "Functions supplies the adapter and exception-propagation context for the failable int function"),
    ("K078", "K086"): (1, "Functions supplies the adapter and exception-propagation context for the failable long-returning function"),
    ("K078", "K093"): (1, "Functions supplies the adapter and exception-propagation context for the failable int consumer"),
    ("K078", "K095"): (1, "Functions supplies the adapter and exception-propagation context for the failable long function"),
    ("K080", "K078"): (1, "the failable function's typed NOP contract is partially useful for generic function adapters"),
    ("K086", "K078"): (1, "the failable function's typed NOP contract is partially useful for generic function adapters"),
    ("K093", "K078"): (1, "the failable consumer's chaining contract is partially useful for generic function adapters"),
    ("K095", "K078"): (1, "the failable function's typed NOP contract is partially useful for generic function adapters"),
    ("K084", "K094"): (1, "ToStringBuilder delegates to ToStringStyle; the candidate's registry NPE exposes a concrete style-lifecycle risk"),
    ("K094", "K084"): (1, "ToStringBuilder is the direct caller of ToStringStyle append and registry behavior"),
    ("K090", "K094"): (1, "the passing style subclass supplies a related style-initialization pattern"),
    ("K094", "K090"): (1, "the base style and its failure are partially relevant to a style subclass"),
    ("K084", "K090"): (1, "the builder consumes a style subclass, but constructor initialization transfers only partially"),
    ("K090", "K084"): (1, "the builder is a related consumer of the multiline style"),
    ("K092", "K100"): (1, "both changes handle date/time formatting state; the formatter's invalid-pattern diagnostic is partially informative"),
    ("K100", "K092"): (1, "both changes handle date/time formatting state; the timezone sign edge case is partially informative"),
    ("K087", "K098"): (1, "both implement joining of sequences into text, but through different abstractions"),
    ("K098", "K087"): (1, "both implement joining of sequences into text, but through different abstractions"),
}


def labels():
    result = {}
    for members, reason in HIGH_GROUPS.items():
        for query in members:
            for candidate in members:
                if query != candidate:
                    result[(query, candidate)] = (2, reason)
    result.update(DIRECTED)
    return result


def main():
    harness_root = Path(__file__).resolve().parents[2]
    run = harness_root / "runs/gpt54nano-agent-subset100/without-checkstyle"
    output = run / "annotation/relevance_judgments_assistant.csv"
    corpus, _ = load_inputs(run)
    judgments = labels()
    ids = {record["record_id"] for record in corpus}
    if any(query not in ids or candidate not in ids or query == candidate for query, candidate in judgments):
        raise ValueError("Annotation map contains an invalid record ID")

    fields = (*PAIR_FIELDS, "annotator", "reason", "basis")
    counts = Counter()
    with output.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        for query_id, candidate_id, query, candidate in pairs_for(corpus):
            grade, reason = judgments.get((query["record_id"], candidate["record_id"]), (0, "No transferable functional mechanism or diagnostic identified."))
            counts[grade] += 1
            writer.writerow({
                "query_id": query_id,
                "candidate_id": candidate_id,
                "query_class": Path(query["task_id"]).name,
                "candidate_class": Path(candidate["task_id"]).name,
                "relevance": grade,
                "annotator": "Codex assistant; no Checkstyle",
                "reason": reason,
                "basis": "functional_or_diagnostic" if grade else "no_transfer_identified",
            })
    write_json(output.with_suffix(".summary.json"), {
        "source": "instruction.md",
        "corpus": str(run / "memory_corpus.jsonl"),
        "criteria": "Functional transfer or directly relevant compile/test diagnostics; code-style similarity excluded.",
        "pairs": sum(counts.values()),
        "grade_counts": {str(grade): counts[grade] for grade in range(3)},
        "nonzero_pairs": sum(value > 0 for value, _ in judgments.values()),
    })
    print(f"Wrote {sum(counts.values())} judgments to {output}")
    print(dict(sorted(counts.items())))


if __name__ == "__main__":
    main()
