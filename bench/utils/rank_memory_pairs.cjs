"use strict";

const fs = require("node:fs");
const { BM25Index } = require("../../src/memory/BM25Index");
const { DiffNormalizer } = require("../../src/memory/DiffNormalizer");
const { Reranker } = require("../../src/memory/Reranker");

const normalizer = new DiffNormalizer();
const bm25 = new BM25Index();
const reranker = new Reranker();
const rows = JSON.parse(fs.readFileSync(0, "utf8"));

const features = rows.map(row => {
  const { tokens, methods } = normalizer.buildQuery([{
    path: row.target,
    originalContent: row.original_code,
    proposedContent: row.proposed_code,
  }]);
  const changed = row.changed_methods.flatMap(method => [method.fqn, method.signature]).filter(Boolean);
  return {
    id: row.record_id,
    tokens,
    methods: [...new Set([...methods, ...changed])],
    callers: row.call_context.callers,
    callees: row.call_context.callees,
    bytecode: row.bytecode_features,
  };
});

// The limits are those used for stored entries by MemoryManager.
const entries = features.map(feature => ({
  id: feature.id,
  tokens: feature.tokens.slice(0, 600),
  methods: feature.methods.slice(0, 60),
  callGraph: { callers: feature.callers.slice(0, 60), callees: feature.callees.slice(0, 60) },
  bytecode: feature.bytecode ? { ngrams: feature.bytecode.ngrams.slice(0, 400) } : null,
}));

const rankings = features.map(query => {
  const candidates = entries.filter(entry => entry.id !== query.id);
  const shortlist = bm25.search(query.tokens, candidates).slice(0, 50);
  const top = reranker.rerank({ query, bm25Results: shortlist, topK: 3 });
  return {
    record_id: query.id,
    query_token_count: query.tokens.length,
    bm25_top50: shortlist.map(({ entry }) => entry.id),
    reranked_top3: top.map(({ entry }) => entry.id),
  };
});

process.stdout.write(JSON.stringify(rankings));
