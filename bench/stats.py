import json
import os
import math
import random
from pathlib import Path

import numpy as np
import pandas as pd
import statsmodels.formula.api as smf
from statsmodels.stats.contingency_tables import mcnemar
from statsmodels.stats.proportion import proportion_confint


ROOT = Path(os.environ.get("BENCH_RESULTS_DIR", str(Path(__file__).resolve().parent / "experiments" / "full"))).resolve()
RESULTS = ROOT / "results.json"

with open(RESULTS, "r", encoding="utf-8") as f:
    data = json.load(f)


# ---------------------------------------------------------------------
# Flatten results.json to task-level dataframe
# ---------------------------------------------------------------------

rows = []

for config_name, cfg in data["configs"].items():
    axes = cfg["axes"]

    per_task = {
        r["task_id"]: r
        for r in cfg.get("perTask", [])
    }

    for task_id, r in per_task.items():
        rows.append({
            "config": config_name,
            "task_id": task_id,

            "fb": int(bool(axes["fb"])),
            "budget": int(axes["budget"]),
            "budget8": int(int(axes["budget"]) == 8),
            "mem": int(bool(axes["memory"])),
            "rag": int(bool(axes["rag"])),

            "compiled": int(bool(r.get("compiled", r.get("compile_errors", 1) == 0))),
            "passed": int(bool(r.get("pass", False))),
        })

df = pd.DataFrame(rows)

if df.empty:
    raise RuntimeError("No task-level results found in results.json")


# ---------------------------------------------------------------------
# Wilson CI
# ---------------------------------------------------------------------

def wilson_ci(successes, total, alpha=0.05):
    low, high = proportion_confint(
        successes,
        total,
        alpha=alpha,
        method="wilson",
    )
    return low, high


print("\n=== Wilson CI by configuration ===\n")

summary_rows = []

for config, g in df.groupby("config"):
    n = len(g)

    c = int(g["compiled"].sum())
    p = int(g["passed"].sum())

    c_lo, c_hi = wilson_ci(c, n)
    p_lo, p_hi = wilson_ci(p, n)

    summary_rows.append({
        "config": config,
        "n": n,
        "compile_rate": c / n,
        "compile_ci_low": c_lo,
        "compile_ci_high": c_hi,
        "pass_at_1": p / n,
        "pass_ci_low": p_lo,
        "pass_ci_high": p_hi,
    })

summary = pd.DataFrame(summary_rows).sort_values("config")

print(summary.to_string(index=False))


# ---------------------------------------------------------------------
# Paired marginal effects
# ---------------------------------------------------------------------

FACTORS = {
    "fb": ("fb", 0, 1),
    "budget": ("budget", 3, 8),
    "mem": ("mem", 0, 1),
    "rag": ("rag", 0, 1),
}


def paired_differences(df, factor, metric):
    col, off_value, on_value = FACTORS[factor]

    other_cols = [
        c for c in ["fb", "budget", "mem", "rag"]
        if c != col
    ]

    diffs = []

    for _, subset in df.groupby(other_cols):
        off = subset[subset[col] == off_value][["task_id", metric]]
        on = subset[subset[col] == on_value][["task_id", metric]]

        merged = off.merge(
            on,
            on="task_id",
            suffixes=("_off", "_on"),
        )

        if merged.empty:
            continue

        diffs.extend(
            (
                merged[f"{metric}_on"]
                - merged[f"{metric}_off"]
            ).tolist()
        )

    return np.asarray(diffs, dtype=float)


# ---------------------------------------------------------------------
# Bootstrap CI for marginal effects
# ---------------------------------------------------------------------

def bootstrap_ci(values, n_boot=10000, alpha=0.05, seed=42):
    rng = np.random.default_rng(seed)

    values = np.asarray(values, dtype=float)

    if len(values) == 0:
        return math.nan, math.nan, math.nan

    estimate = values.mean()

    boot = np.empty(n_boot)

    for i in range(n_boot):
        sample = rng.choice(
            values,
            size=len(values),
            replace=True,
        )
        boot[i] = sample.mean()

    lo = np.quantile(boot, alpha / 2)
    hi = np.quantile(boot, 1 - alpha / 2)

    return estimate, lo, hi


print("\n=== Marginal effects + bootstrap CI ===\n")

effect_rows = []

for factor in FACTORS:
    for metric in ["compiled", "passed"]:
        diffs = paired_differences(
            df,
            factor,
            metric,
        )

        mean, lo, hi = bootstrap_ci(diffs)

        effect_rows.append({
            "factor": factor,
            "metric": metric,
            "effect_pp": mean * 100,
            "ci_low_pp": lo * 100,
            "ci_high_pp": hi * 100,
            "n_pairs": len(diffs),
        })

effects = pd.DataFrame(effect_rows)

print(effects.to_string(index=False))


# ---------------------------------------------------------------------
# McNemar tests
# ---------------------------------------------------------------------

def mcnemar_for_factor(df, factor, metric):
    col, off_value, on_value = FACTORS[factor]

    other_cols = [
        c for c in ["fb", "budget", "mem", "rag"]
        if c != col
    ]

    b = 0
    c = 0

    for _, subset in df.groupby(other_cols):
        off = subset[subset[col] == off_value][["task_id", metric]]
        on = subset[subset[col] == on_value][["task_id", metric]]

        merged = off.merge(
            on,
            on="task_id",
            suffixes=("_off", "_on"),
        )

        for _, row in merged.iterrows():
            x = int(row[f"{metric}_off"])
            y = int(row[f"{metric}_on"])

            if x == 0 and y == 1:
                b += 1
            elif x == 1 and y == 0:
                c += 1

    table = [[0, b], [c, 0]]

    result = mcnemar(
        table,
        exact=True,
    )

    return b, c, result.pvalue


print("\n=== McNemar tests ===\n")

mcnemar_rows = []

for factor in FACTORS:
    for metric in ["compiled", "passed"]:
        b, c, p = mcnemar_for_factor(
            df,
            factor,
            metric,
        )

        mcnemar_rows.append({
            "factor": factor,
            "metric": metric,
            "0_to_1": b,
            "1_to_0": c,
            "p_value": p,
        })

mc = pd.DataFrame(mcnemar_rows)

print(mc.to_string(index=False))


# ---------------------------------------------------------------------
# Logistic regression with interactions
#
# compiled ~ fb * budget8 * mem * rag
# ---------------------------------------------------------------------

print("\n=== Logistic regression: compiled ===\n")

model = smf.logit(
    "compiled ~ fb * budget8 * mem * rag",
    data=df,
).fit(
    disp=False
)

print(model.summary())


# ---------------------------------------------------------------------
# Save outputs
# ---------------------------------------------------------------------

OUT = ROOT / "analysis"
OUT.mkdir(exist_ok=True)

summary.to_csv(
    OUT / "wilson_ci.csv",
    index=False,
)

effects.to_csv(
    OUT / "marginal_effects_bootstrap.csv",
    index=False,
)

mc.to_csv(
    OUT / "mcnemar.csv",
    index=False,
)

with open(
    OUT / "logit_compiled.txt",
    "w",
    encoding="utf-8",
) as f:
    f.write(model.summary().as_text())

print("\nSaved statistical outputs to analysis/\n")