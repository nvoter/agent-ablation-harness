"use strict";

// Renders results.json into:
//   - comparison table
//   - marginal effects for each factor
//
// Output:
//   - console
//   - bench/report.md
//   - bench/report.csv

const fs = require("fs");
const path = require("path");

const BENCH = require("./settings").resultsDir;

const results = JSON.parse(
  fs.readFileSync(
    path.join(BENCH, "results.json"),
    "utf8"
  )
);

const pct = (x) => `${(100 * x).toFixed(1)}%`;
const yn = (b) => (b ? "✓" : "·");


// -----------------------------------------------------------------------------
// Configuration order
// -----------------------------------------------------------------------------

const order = [];

for (const fb of [0, 1]) {
  for (const budget of [3, 8]) {
    for (const mem of [0, 1]) {
      for (const rag of [0, 1]) {
        order.push(
          `fb${fb}_b${budget}_mem${mem}_rag${rag}`
        );
      }
    }
  }
}

const names = order.filter(
  (name) => results.configs[name]
);


// -----------------------------------------------------------------------------
// Rows
// -----------------------------------------------------------------------------

const rows = names.map((name) => {
  const c = results.configs[name];

  return {
    name,

    fb: !!c.axes.fb,
    budget: c.axes.budget,
    mem: !!c.axes.memory,
    rag: !!c.axes.rag,

    compiled: c.compiled,
    passed: c.passed,
    total: c.total,

    compileRate: c.compileRate,
    passAt1: c.passAt1,
  };
});


// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function configName({
  fb,
  budget,
  mem,
  rag,
}) {
  return [
    `fb${fb ? 1 : 0}`,
    `b${budget}`,
    `mem${mem ? 1 : 0}`,
    `rag${rag ? 1 : 0}`,
  ].join("_");
}


function average(values) {
  if (!values.length) {
    return 0;
  }

  return (
    values.reduce((a, b) => a + b, 0) /
    values.length
  );
}


// -----------------------------------------------------------------------------
// Marginal effects
// -----------------------------------------------------------------------------

function marginalEffect(axis, metric) {
  const deltas = [];

  for (const row of rows) {
    let off;
    let on;

    if (axis === "fb") {
      if (row.fb) continue;

      off = row;

      on = rows.find(
        (r) =>
          r.fb === true &&
          r.budget === row.budget &&
          r.mem === row.mem &&
          r.rag === row.rag
      );
    }

    if (axis === "budget") {
      if (row.budget !== 3) continue;

      off = row;

      on = rows.find(
        (r) =>
          r.fb === row.fb &&
          r.budget === 8 &&
          r.mem === row.mem &&
          r.rag === row.rag
      );
    }

    if (axis === "mem") {
      if (row.mem) continue;

      off = row;

      on = rows.find(
        (r) =>
          r.fb === row.fb &&
          r.budget === row.budget &&
          r.mem === true &&
          r.rag === row.rag
      );
    }

    if (axis === "rag") {
      if (row.rag) continue;

      off = row;

      on = rows.find(
        (r) =>
          r.fb === row.fb &&
          r.budget === row.budget &&
          r.mem === row.mem &&
          r.rag === true
      );
    }

    if (!off || !on) {
      continue;
    }

    deltas.push(
      on[metric] - off[metric]
    );
  }

  return average(deltas);
}


// -----------------------------------------------------------------------------
// Markdown
// -----------------------------------------------------------------------------

const md = [];

md.push(
  "# JavaBench full-factorial experiment"
);

md.push("");

md.push(
  `- Model: \`${results.model}\``
);

md.push(
  `- Tasks: ${rows[0] ? rows[0].total : "?"}`
);

md.push(
  `- Configurations: ${rows.length}`
);

md.push(
  `- Generated: ${results.createdAt}`
);

md.push("");


// -----------------------------------------------------------------------------
// Main comparison table
// -----------------------------------------------------------------------------

md.push("## Конфигурации");

md.push("");

md.push(
  "| Config | FB | Budget | Memory | RAG | CompileRate | Pass@1 |"
);

md.push(
  "|---|:--:|--:|:--:|:--:|--:|--:|"
);

for (const r of rows) {
  md.push(
    `| \`${r.name}\` | ${yn(r.fb)} | ${r.budget} | ${yn(r.mem)} | ${yn(r.rag)} | ${pct(r.compileRate)} (${r.compiled}/${r.total}) | ${pct(r.passAt1)} (${r.passed}/${r.total}) |`
  );
}

md.push("");


// -----------------------------------------------------------------------------
// Marginal effects
// -----------------------------------------------------------------------------

const axisLabels = {
  fb: "Обратная связь компилятора",
  budget: "Бюджет итераций 3 → 8",
  mem: "QKV-память",
  rag: "RAG",
};

md.push(
  "## Средние маржинальные эффекты"
);

md.push("");

md.push(
  "| Фактор | Δ CompileRate | Δ Pass@1 |"
);

md.push(
  "|---|--:|--:|"
);

for (const axis of [
  "fb",
  "budget",
  "mem",
  "rag",
]) {
  const dc = marginalEffect(
    axis,
    "compileRate"
  );

  const dp = marginalEffect(
    axis,
    "passAt1"
  );

  md.push(
    `| ${axisLabels[axis]} | ${dc >= 0 ? "+" : ""}${(100 * dc).toFixed(1)} п.п. | ${dp >= 0 ? "+" : ""}${(100 * dp).toFixed(1)} п.п. |`
  );
}

md.push("");

md.push(
  "> Маржинальный эффект вычисляется как средняя разность между конфигурациями, различающимися только состоянием одного фактора при фиксированных остальных факторах."
);

md.push("");

md.push(
  "> Для фактора budget сравниваются режимы 8 и 3 итерации."
);

md.push("");

md.push(
  "> Полный факторный план: 2⁴ = 16 конфигураций."
);

md.push("");


// -----------------------------------------------------------------------------
// Notes
// -----------------------------------------------------------------------------

md.push("### Оговорки");

md.push(
  "- QKV-память сохраняется между задачами внутри одной конфигурации; порядок задач фиксирован в `subset.json`."
);

md.push(
  "- Compile-probe памяти выполняется независимо от фактора compiler feedback."
);

md.push(
  "- Фактор `fb` определяет только доступ агента к обратной связи компилятора."
);

md.push(
  "- Фактор `budget` определяет только максимальное число итераций агентного цикла."
);

md.push(
  "- Grading tests JavaBench не используются внутри агентного цикла."
);


// -----------------------------------------------------------------------------
// Write Markdown
// -----------------------------------------------------------------------------

const mdText =
  md.join("\n") + "\n";

fs.writeFileSync(
  path.join(BENCH, "report.md"),
  mdText
);


// -----------------------------------------------------------------------------
// CSV
// -----------------------------------------------------------------------------

const csv = [
  [
    "config",
    "fb",
    "budget",
    "memory",
    "rag",
    "compiled",
    "passed",
    "total",
    "compile_rate",
    "pass_at_1",
  ].join(","),
];

for (const r of rows) {
  csv.push(
    [
      r.name,
      r.fb ? 1 : 0,
      r.budget,
      r.mem ? 1 : 0,
      r.rag ? 1 : 0,
      r.compiled,
      r.passed,
      r.total,
      r.compileRate.toFixed(4),
      r.passAt1.toFixed(4),
    ].join(",")
  );
}

fs.writeFileSync(
  path.join(BENCH, "report.csv"),
  csv.join("\n") + "\n"
);


// -----------------------------------------------------------------------------
// Console
// -----------------------------------------------------------------------------

console.log(mdText);

console.log(
  `Wrote ${path.join(BENCH, "report.md")} and report.csv`
);