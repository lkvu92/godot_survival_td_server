#!/usr/bin/env bash
# C274: never source .env or auto-seed production.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PYTHON="${NODE_PYTHON:-${ROOT}/.venv-node/bin/python}"
if [ ! -x "$PYTHON" ]; then
  echo '[ERR] Create .venv-node and install nakama/requirements-node.txt; see deployment/NODE_OPERATIONS.md.' >&2
  exit 1
fi
exec "$PYTHON" "${ROOT}/nakama/node_operator.py" "$@"
