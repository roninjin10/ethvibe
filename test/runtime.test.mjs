import { test } from "node:test";
import assert from "node:assert/strict";
import { Effect, Result } from "effect";
import { Interface } from "ethers";
import * as B from "../dist/brands.js";
import { local, amount, address, EthProvider } from "../dist/runtime.js";
import {
  EvmState,
  nodeHash,
  encode,
  decode,
  hash,
  method,
} from "../dist/state.js";
import {
  ERC20,
  ERC20Client,
  InsufficientBalance,
  InsufficientAllowance,
  sendToken,
} from "../dist/erc20.eth.js";
import {
  Vault,
  Router,
  VaultClient,
  totals,
  minimum,
  SlippageExceeded,
} from "../dist/vault.eth.js";
import {
  Registry,
  Resolver,
  RegistryProtocol,
  resolve,
} from "../dist/ens.eth.js";
import * as abi from "../dist/token.abi.js";
import * as models from "../examples/models.mjs";
const run = Effect.runSync;
const fail = (fx) => {
  const result = run(Effect.result(fx));
  assert.ok(Result.isFailure(result));
  return result.failure;
};
const addr = (n) => B.Address.unsafe("0x" + n.repeat(40));
const alice = addr("1"),
  bob = addr("2"),
  contract = addr("3"),
  dex = addr("4");
const word = (n) => n.toString(16).padStart(64, "0");
const f = ERC20.functions,
  s = ERC20.storage;

test("VIP-83 narrowing, identity and refined Effect boundaries", () => {
  assert.equal(address(alice), alice);
  assert.equal(address("0x1234"), undefined);
  assert.equal(run(amount(5n)), 5n);
  for (const n of [-1n, 2n ** 256n]) assert.ok(fail(amount(n)));
  const input = new Uint8Array([1, 2]);
  assert.equal(run(B.Bytes(input)), input);
  assert.equal(B.Selector(B.Bytes4.unsafe("0x12345678")), "0x12345678");
  assert.equal(B.Hash(B.Bytes32.unsafe("0x" + word(9n))), "0x" + word(9n));
  for (const [guard, max] of [
    [B.Uint8, 255n],
    [B.BasisPoints, 10000n],
    [B.Slot, 2n ** 256n - 1n],
  ]) {
    assert.ok(guard.is(max));
    assert.equal(guard.is(max + 1n), false);
  }
});
test("Keccak, ERC-20 selectors, indexed event topic and full calldata", () => {
  assert.equal(
    hash(new Uint8Array()),
    "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
  );
  for (const [k, v] of Object.entries({
    transfer: "0xa9059cbb",
    approve: "0x095ea7b3",
    transferFrom: "0x23b872dd",
    balanceOf: "0x70a08231",
  }))
    assert.equal(f[k].selector, v);
  assert.equal(abi.transfer, f.transfer.selector);
  assert.equal(abi.Transfer, ERC20.topics.Transfer);
  assert.equal(
    abi.Transfer,
    "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",
  );
  const data = "0xa9059cbb" + word(BigInt(bob)) + word(42n);
  assert.equal(f.transfer.encode(bob, 42n), data);
  assert.deepEqual(f.transfer.decode(data), [bob, 42n]);
  assert.throws(() => f.approve.decode(data), /selector/);
  assert.throws(() => f.transfer.decode(data + "00"));
  assert.equal(
    s.balances(alice),
    64645597833284374999101491072530387695849708184960620911193279577305609644523n,
  );
});
test("ABI dynamic offsets, tuples and fixed-width alignment", () => {
  const raw =
    "0x" + word(64n) + word(1n) + word(4n) + "64617665".padEnd(64, "0");
  assert.equal(encode(["bytes", "bool"], ["0x64617665", true]), raw);
  const types = [
    "uint8",
    "uint256",
    "address",
    "bool",
    "bytes4",
    "bytes32",
    "string",
    "bytes",
    "tuple(uint256,string)",
  ];
  const values = [
    255n,
    2n ** 255n,
    alice,
    false,
    "0xa9059cbb",
    "0x" + word(1n),
    "Ξ",
    "0x1234",
    [3n, "hi"],
  ];
  assert.deepEqual(decode(types, encode(types, values)), values);
  assert.equal(
    encode(["bytes4"], ["0x12345678"]),
    "0x" + "12345678".padEnd(64, "0"),
  );
  assert.throws(() => encode(["uint8"], [256n]));
});
test("eth_call discards writes, ERC20 commits logs and reverts undo partial allowance writes", () => {
  const state = new EvmState(),
    provider = local(state);
  models.token(state, contract, alice, 100n);
  const a = ERC20.connect(provider, contract, alice),
    b = ERC20.connect(provider, contract, bob);
  const call = provider.eth_call(contract, alice, f.transfer.encode(bob, 10n));
  assert.equal(run(call), "0x" + word(1n));
  assert.equal(state.logs.length, 0);
  assert.equal(run(a.balanceOf(alice)), 100n);
  run(Effect.provideService(sendToken(bob, 10n), ERC20Client, a));
  assert.deepEqual(state.logs[0].topics, [
    abi.Transfer,
    "0x" + word(BigInt(alice)),
    "0x" + word(BigInt(bob)),
  ]);
  assert.equal(state.logs[0].data, "0x" + word(10n));
  assert.ok(
    fail(b.transferFrom(alice, bob, 1n)) instanceof InsufficientAllowance,
  );
  run(a.approve(bob, 120n));
  const error = fail(b.transferFrom(alice, bob, 95n));
  assert.ok(error instanceof InsufficientBalance);
  assert.equal(error.need, 95n);
  assert.equal(error.have, 90n);
  assert.equal(run(a.allowance(alice, bob)), 120n);
  assert.equal(state.logs.length, 2);
  run(b.transferFrom(alice, bob, 20n));
  assert.equal(run(a.balanceOf(alice)), 70n);
  assert.equal(run(b.balanceOf(bob)), 30n);
  assert.equal(run(a.allowance(alice, bob)), 100n);
  const read = Effect.flatMap(EthProvider, (p) =>
    p.eth_getStorageAt(contract, s.balances(bob)),
  );
  assert.equal(
    run(Effect.provideService(read, EthProvider, provider)),
    "0x" + word(30n),
  );
  const fork = state.fork();
  const child = ERC20.connect(local(fork), contract, bob);
  run(child.transfer(alice, 1n));
  assert.equal(run(b.balanceOf(bob)), 30n);
  assert.equal(state.logs.length, 3);
  assert.equal(fork.logs.length, 4);
  run(b.transfer(alice, 3n));
  assert.equal(run(b.balanceOf(bob)), 27n);
  assert.equal(run(child.balanceOf(bob)), 29n);
  assert.equal(state.logs.length, 4);
  assert.equal(state.logs[3].data, "0x" + word(3n));
  assert.equal(fork.logs.length, 4);
  assert.equal(fork.logs[3].data, "0x" + word(1n));
});
test("vault pro-rata rounding, try.all reads, constant product and slippage guard", async () => {
  const state = new EvmState(),
    p = local(state);
  models.vault(state, contract);
  models.router(state, dex, 1000n, 2000n);
  const v = Vault.connect(p, contract, alice),
    r = Router.connect(p, dex, alice);
  assert.equal(run(v.deposit(100n, alice)), 100n);
  state.seed(contract, Vault.storage.assets, 150n);
  assert.equal(run(v.deposit(10n, bob)), 6n);
  assert.deepEqual(
    await Effect.runPromise(Effect.provideService(totals(), VaultClient, v)),
    [160n, 106n],
  );
  const e = fail(r.swap(100n, 182n));
  assert.ok(e instanceof SlippageExceeded);
  assert.equal(e.received, 181n);
  assert.equal(state.logs.length, 0);
  assert.equal(run(r.swap(100n, run(minimum(182n, 100n)))), 181n);
  const x = BigInt(state.word(dex, Router.storage.reserveIn)),
    y = BigInt(state.word(dex, Router.storage.reserveOut));
  assert.ok(x * y >= 2000000n);
  assert.equal(state.logs[0].topics[0], Router.topics.Swap);
});
test("ENS protocol composes a registry and resolver", () => {
  const state = new EvmState(),
    p = local(state),
    node = nodeHash("eth");
  assert.equal(
    node,
    "0x93cdeb708b7545dc668eb9280176169d1c33cfd8ed6f04690a0bcc88a93fc4ae",
  );
  models.ens(state, contract, dex, node);
  const self = Registry.connect(p, contract, alice);
  const resolver = Resolver.connect(p, run(self.resolver(node)), alice);
  run(resolver.setAddr(node, bob));
  assert.equal(
    run(
      Effect.provideService(resolve(node), RegistryProtocol, {
        self,
        resolver,
      }),
    ),
    bob,
  );
});
test("lowered .abi imports and isolated fork declarations", async () => {
  const { matchesSignature } = await import("../dist/erc20.eth.js");
  assert.equal(matchesSignature, true);
  const { candidate, base } = await import("../dist/fork.eth.js");
  candidate.seed(contract, s.totalSupply, 42n);
  assert.equal(BigInt(base.word(contract, s.totalSupply)), 0n);
});
test("static handlers cannot publish writes or logs", () => {
  const state = new EvmState();
  state.deploy(contract, ERC20.abi, {
    balanceOf(ctx) {
      ctx.write(s.totalSupply, 5n);
      return 5n;
    },
  });
  assert.throws(
    () => run(ERC20.connect(local(state), contract, alice).balanceOf(bob)),
    /Static call violation/,
  );
  assert.equal(BigInt(state.word(contract, s.totalSupply)), 0n);
});

test("async handlers discard staged changes even for boolean results", async () => {
  const state = new EvmState();
  const client = ERC20.connect(local(state), contract, alice);
  function deploy(result) {
    state.deploy(contract, ERC20.abi, {
      transfer(ctx) {
        ctx.write(s.totalSupply, 1n);
        ctx.emit("Transfer", alice, bob, 1n);
        return result();
      },
    });
  }
  for (const result of [
    async () => false,
    async () => {
      await Promise.resolve();
      throw Error("late failure");
    },
    () => ({ then: (resolve) => resolve(false) }),
  ]) {
    deploy(result);
    assert.throws(
      () => run(Effect.result(client.transfer(bob, 1n))),
      /handlers must be synchronous/,
    );
    // Give the test runner a turn to detect any unhandled rejection.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(BigInt(state.word(contract, s.totalSupply)), 0n);
    assert.deepEqual(state.logs, []);
  }
  deploy(() => false);
  assert.equal(run(client.transfer(bob, 1n)), false);
  assert.equal(BigInt(state.word(contract, s.totalSupply)), 1n);
  assert.equal(state.logs.length, 1);
});

test("only canonical provider revert bytes become domain errors", () => {
  const abi = [
    { type: "error", name: "Bad", inputs: [{ name: "n", type: "uint8" }] },
  ];
  const canonical = new Interface(abi).encodeErrorResult("Bad", [0n]);
  const transfer = (data) =>
    method(
      contract,
      alice,
      () => Effect.fail(data),
      f.transfer,
      abi,
      { Bad: (n) => Error("Bad " + n) },
      { Bad: ["Uint8"] },
    )(bob, 1n);
  assert.equal(
    fail(transfer("0x" + canonical.slice(2).toUpperCase())).message,
    "Bad 0",
  );
  for (const malformed of [
    canonical.slice(0, 10) + word(256n),
    canonical + "00",
  ])
    assert.throws(
      () => run(Effect.result(transfer(malformed))),
      /Noncanonical ABI revert data/,
    );
});
