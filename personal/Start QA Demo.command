#!/bin/sh
set -eu
unset NODE_OPTIONS NODE_PATH
qa_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
exec "$qa_dir/runtime/node" "$qa_dir/personal/launcher.mjs" start --demo "$@"
