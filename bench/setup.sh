#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
if [[ -n "${BENCH_JAVA_HOME:-}" ]]; then
  export JAVA_HOME="$BENCH_JAVA_HOME"
  export PATH="$JAVA_HOME/bin:$PATH"
fi
command -v node >/dev/null
command -v npm >/dev/null
command -v java >/dev/null
command -v mvn >/dev/null
node -e 'if(Number(process.versions.node.split(".")[0])<20)throw Error("Node.js >=20 required")'
if ! java -XshowSettings:properties -version 2>&1 | sed -n '/java.specification.version = /p' | awk '{print $3}' | grep -qx 21; then
  echo 'Use JDK 21: export BENCH_JAVA_HOME=/path/to/jdk-21' >&2
  exit 1
fi
python3 -c 'import sys; assert (3,9)<=sys.version_info[:2]<(3,13), "Use Python 3.9–3.12 (3.11 recommended)"'
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm ci --omit=dev
node smoke.js
node --test test-harness.js
.venv/bin/python test_scoring.py
node run-ablation.js --check
