#!/usr/bin/env bash
set -euo pipefail
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
npm pack --silent --pack-destination "$dir"
cd "$dir"
echo '{"type":"module","private":true}' > package.json
npm i --no-audit --no-fund ./ethvibe-*.tgz
echo 'export brand Customer = string' > customers.vibe
echo '{"vibe":{"globalBrands":["./customers.vibe"]}}' > ethvibe.json
echo 'contract Token { view fn balanceOf(owner: Address) -> Uint256 }
export const customer = Customer("alice")' > demo.eth
node_modules/.bin/ethvibe build demo.eth
node --input-type=module <<'JS'
import assert from "node:assert/strict"
import {Token,customer} from "./dist/demo.eth.js"
import {Address} from "ethvibe/eth-brands"
assert.equal(customer,"alice")
assert.equal(Token.functions.balanceOf.encode(Address.unsafe("0x"+"00".repeat(20))),"0x70a08231"+"0".repeat(64))
JS
