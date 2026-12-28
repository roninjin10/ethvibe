import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const bin = "bin/ethvibe.mjs";
const cli = (...args) =>
  execFileSync(process.execPath, [bin, ...args], { encoding: "utf8" });

test("Docs: Running `ethvibe prompt` prints the agent guide from SKILL.md.", () => {
  assert.equal(cli("prompt"), readFileSync("SKILL.md", "utf8"));
});

test("Docs: The ERC-20 example gives transfer selector 0xa9059cbb and places balances in slot 1.", () => {
  const contracts = JSON.parse(cli("selectors", "examples/erc20.eth"));
  assert.equal(contracts.length, 1);
  const [token] = contracts;
  assert.equal(token.name, "ERC20");
  assert.equal(token.selectors.balanceOf, "0x70a08231");
  assert.equal(token.selectors.transfer, "0xa9059cbb");
  assert.equal(token.storage.balances, "1");
  assert.equal(token.storage.totalSupply, "0");
});
