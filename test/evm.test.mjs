import { test } from "node:test";
import assert from "node:assert/strict";
import { Effect, Result } from "effect";
import { bytecode } from "../dist/bytecode.js";
import { Register } from "../dist/register.eth.js";
import { ERC20, InsufficientBalance } from "../dist/erc20.eth.js";
import { Interface } from "ethers";

test("EVM bytecode executes CALLDATALOAD, SSTORE, LOG0, RETURN and REVERT", async () => {
  const owner = "0x" + "11".repeat(20),
    to = "0x" + "22".repeat(20),
    broken = "0x" + "33".repeat(20);
  // load first ABI word, store in slot zero, copy to memory, log and return
  const code = "0x6004358060005560005260206000a060206000f3";
  const data = new Interface(ERC20.abi).encodeErrorResult(
    "InsufficientBalance",
    [2n, 9n],
  );
  // change storage, copy 68 bytes from code offset 17, then revert
  const revert = "0x60016000556044601160003960446000fd" + data.slice(2);
  const { provider, logs } = await bytecode([
    { address: to, code },
    { address: broken, code: revert },
  ]);
  const run = Effect.runPromise;
  const read = async (target) =>
    BigInt(
      await run(provider.eth_getStorageAt(target, Register.storage.value)),
    );
  const call = Register.functions.store.encode(42n);
  assert.equal(BigInt(await run(provider.eth_call(to, owner, call))), 42n);
  assert.equal(await read(to), 0n);
  assert.equal(logs.length, 0);
  const register = Register.connect(provider, to, owner);
  assert.equal(await run(register.store(42n)), 42n);
  assert.equal(await read(to), 42n);
  assert.equal(logs.length, 1);
  assert.equal(BigInt(logs[0].data), 42n);
  const failed = await run(
    Effect.result(ERC20.connect(provider, broken, owner).transfer(to, 9n)),
  );
  assert.ok(Result.isFailure(failed));
  assert.ok(failed.failure instanceof InsufficientBalance);
  assert.equal(failed.failure.need, 9n);
  assert.equal(await read(broken), 0n);
});
