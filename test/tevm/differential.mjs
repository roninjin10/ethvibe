import assert from "node:assert/strict";
import test from "node:test";
import { createEVM } from "@ethereumjs/evm";
import {
  TevmEngineLayer,
  ethCall,
  makeCommonLayer,
  tevmGetAccount,
  tevmNodeInfo,
  tevmSetAccount,
} from "@tevm/effect";
import { ZevmBackendNode } from "@tevm/effect/platform/node";
import { Effect, Layer } from "effect";
import { bytecode } from "../../dist/bytecode.js";

const from = "0x" + "11".repeat(20);
const to = "0x" + "22".repeat(20);
const data = "0x";
const empty = { balance: 0n, nonce: 0n, storage: {}, code: "0x" };

async function nativeCall(code) {
  // bytecode() uses createEVM's defaults. Check what the native node actually
  // selected so an ignored hardfork option cannot silently change the fixture.
  const { common } = await createEVM();
  const chainId = Number(common.chainId());
  const hardfork = common.hardfork();
  const engine = Layer.provide(
    TevmEngineLayer,
    Layer.merge(makeCommonLayer({ chainId, hardfork }), ZevmBackendNode()),
  );
  const execute = Effect.gen(function* () {
    const info = yield* tevmNodeInfo();
    assert.equal(Number(info.chainId), chainId);
    assert.equal(info.hardFork, hardfork);
    const account = { ...empty, address: to, code };
    yield* tevmSetAccount(account);
    assert.deepEqual(yield* tevmGetAccount(to), account);
    assert.deepEqual(yield* tevmGetAccount(from), { ...empty, address: from });
    return yield* Effect.result(
      ethCall({ from, to, data, value: 0n, gas: 10_000_000n }),
    );
  });
  return Effect.runPromise(Effect.provide(execute, engine));
}

for (const { name, code, expected, reverts } of [
  {
    name: "return a 32-byte word",
    code: "0x602a60005260206000f3",
    expected: "0x" + "00".repeat(31) + "2a",
    reverts: false,
  },
  {
    name: "revert with four bytes",
    code: "0x63deadbeef6000526004601cfd",
    expected: "0xdeadbeef",
    reverts: true,
  },
]) {
  test("EthVibe and Tevm Effect eth_call both " + name, async () => {
    const { provider } = await bytecode([{ address: to, code }]);
    const reference = await Effect.runPromise(
      Effect.result(provider.eth_call(to, from, data)),
    );
    const native = await nativeCall(code);
    assert.equal(reference._tag, reverts ? "Failure" : "Success");
    assert.equal(native._tag, reference._tag);
    if (reverts) {
      // A transport or configuration failure is never a contract revert.
      assert.equal(native.failure._tag, "TransportError");
      assert.equal(native.failure.method, "eth_call");
      assert.equal(native.failure.code, 3);
      assert.equal(native.failure.cause._tag, "ExecutionRevertedError");
      assert.equal(reference.failure, expected);
      assert.equal(native.failure.data, reference.failure);
    } else {
      assert.equal(reference.success, expected);
      assert.equal(native.success, reference.success);
    }
  });
}
