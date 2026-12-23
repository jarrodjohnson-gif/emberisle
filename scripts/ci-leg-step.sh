#!/usr/bin/env bash
# The shell for every `run:` step in the browser legs (ci.yml, `defaults.run.shell`).
# Runs the step unless scripts/ci-legs.mjs listed the legs this pull request can affect and this leg is not one of them.
# An empty, unknown or malformed list runs the step. Proof: scripts/ci-legs-prove.mjs.
# Usage: ci-leg-step.sh legs=<all|none|leg+leg> <this leg> <step script>
legs="${1#legs=}"
if [[ "$legs" == none || "$legs" =~ ^[a-z0-9-]+(\+[a-z0-9-]+)*$ ]] && [[ "$legs" != all && "+$legs+" != *"+$2+"* ]]; then
  echo "Not run: this pull request changes only proofs in other legs ($legs). scripts/ci-legs.mjs decides."
  exit 0
fi
exec bash -e "$3"
