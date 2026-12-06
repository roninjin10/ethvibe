#!/usr/bin/env bash
set -euo pipefail
mkdir -p docs/evidence
bash test/probe.sh > docs/evidence/vip83.txt
node bin/ethvibe.mjs selectors examples/erc20.eth > docs/evidence/erc20.json
npm test > docs/evidence/tests.txt
: > docs/evidence/diagnostics.txt
reject() {
  local out
  if out=$(node bin/ethvibe.mjs check "$@" 2>&1); then echo "Unexpected success $*"; exit 1; fi
  echo "$out" | grep 'error ' >> docs/evidence/diagnostics.txt
}
reject test/fixtures/bad-{default,generic}.eth
reject test/fixtures/bad-{brands,call,calldata,composed,global,global2,nominal,predicate}.eth
reject test/fixtures/bad-{slot,selector,abi,address,hex,view,emit,revert,fee,byte}.eth
for code in EK830{1..6} ET100{1..6} EK9201 TS2322 TS2345 TS2339; do
  grep -q "error $code:" docs/evidence/diagnostics.txt
done
