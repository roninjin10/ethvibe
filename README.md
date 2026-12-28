# EthVibe

[![CI](https://github.com/roninjin10/ethvibe/actions/workflows/ci.yml/badge.svg)](https://github.com/roninjin10/ethvibe/actions/workflows/ci.yml)

A contract interface, a checked client and a local Ethereum experiment from the same source. EthVibe layers two small declaration grammars on **VibeLang 0.0.16** and **Effect 4.2.1**. One npm package ships the compiler, global brands and both execution providers.

```text
3   .eth   contract ERC20 · protocol Vault · service clients · typed reverts
       ↑   import { transfer } from "./token.abi.vibe"
2   .abi   signature · topic · Keccak-256 · Solidity ABI and mapping slots
       ↑   Address, Selector, Hash, Wei, Slot
1   .vibe  VIP-83 global brands over string, Uint8Array and bigint
```

## First run

Use Node 26.15.1 in the checkout. The install builds the package and examples.
`npm test` rebuilds both before checking consumers and running the suites.

```sh
npm ci
node bin/ethvibe.mjs selectors examples/erc20.eth
node bin/ethvibe.mjs lower examples/vault.eth
node bin/ethvibe.mjs check examples/vault.eth
node bin/ethvibe.mjs build examples/*.abi examples/*.eth
npm test
```

```ts
contract ERC20 {
  revert InsufficientBalance { have: Uint256; need: Uint256 }
  event Transfer { from: indexed Address; to: indexed Address; value: Uint256 }
  storage slot 0 totalSupply: Uint256
  storage mapping slot 1 balances: Address => Uint256
  view fn balanceOf(owner: Address) -> Uint256
  write fn transfer(to: Address, amount: Uint256) -> boolean ! InsufficientBalance
}
```

The [full ERC-20](examples/erc20.eth) also declares approvals, allowances and delegated transfers. [Vault and Router](examples/vault.eth) batch reads with `try.all` and guard swaps with a minimum output. [ENS](examples/ens.eth) combines a registry with a resolver.

| ERC-20 declaration | Wire value or layout |
| --- | --- |
| `transfer(address,uint256)` | `0xa9059cbb` |
| `balanceOf(address)` | `0x70a08231` |
| `approve(address,uint256)` | `0x095ea7b3` |
| `transferFrom(address,address,uint256)` | `0x23b872dd` |
| `Transfer(address,address,uint256)` | `0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef` |
| `totalSupply` | slot 0 |
| `balances[a]` | `keccak256(abi.encode(a, uint256(1)))` |
| `allowances[a][b]` | hash a with slot 2, then b with the resulting slot |

## Execute locally

Run this in a Node ESM module at the checkout root after installation.

```js
import { Effect } from "effect"
import { Address, Uint256 } from "./dist/brands.js"
import { EvmState } from "./dist/state.js"
import { local } from "./dist/runtime.js"
import { ERC20 } from "./dist/erc20.eth.js"
import { token } from "./examples/models.mjs"

const address = digit => Address.unsafe("0x" + digit.repeat(40))
const [alice, bob, target] = ["1", "2", "3"].map(address)
const chain = new EvmState()
token(chain, target, alice, 100n)
const client = ERC20.connect(local(chain), target, alice)
await Effect.runPromise(client.transfer(bob, Uint256.unsafe(7n)))
console.log(await Effect.runPromise(client.balanceOf(bob))) // 7n
```

Use [runtime bytecode](test/evm.test.mjs) for opcode execution or [model handlers](examples/models.mjs) for transparent state transitions. Both providers take ABI calldata. Calls discard changes and successful sends commit logs and storage.

### Compare read-only bytecode with Tevm Effect

After `npm ci`, install the optional native ZEVM binding and run the [differential test](test/tevm/differential.mjs).

```sh
npm ci --prefix test/tevm
npm run test:tevm
```

Each case executes the same runtime code in EthVibe's EthereumJS provider and a fresh `@tevm/effect` node. The test checks the chain ID, hardfork, sender and contract state before comparing a returned word and the bytes of a typed revert. No RPC endpoint or keys are needed. Sends, persistence and rollback are outside this comparison. The native dependency stays out of the package and the default test run.

## What the compiler catches

| Mistake | Diagnostic |
| --- | --- |
| Address in a node hash field, plain Bytes32 as Hash, Wei as Gwei or Slot | TS2322 |
| Raw string as Selector, Wei as token amount, approval calldata decoded as a transfer | TS2345 |
| Calling an undeclared method | TS2339 |
| Escaping a declared revert from a no-failure effect | EK9201 |
| Testing a nominal brand with `is` | EK8301 |
| Duplicate slot or selector, bad ABI or hex, view mutation, unknown revert, invalid bounds | ET1001–ET1006 |

**Release caveat.** Native `export global brand` typechecks across modules. The pinned compiler omits runtime imports and rejects the proposed `vibe.globalBrands` option. EthVibe bridges both in its CLI. See the [native probe](docs/evidence/vip83.txt) and [language guide](docs/language.md) for exact behavior.

[Evidence](docs/evidence/) · [Agent instructions](SKILL.md) · [Ordinary TypeScript consumer](test/consumer.ts)

## Lowering contract

The line-based [VibeLang 0.0.16 dialect types](https://raw.githubusercontent.com/roninjin10/agentvibe/69cec89fc1cc692ca13601af92d3b02a2dbd1a60/src/lowering.d.mts) are shared with AgentVibe. Refresh the exact copy from the repository root with

```sh
curl -fsSL https://raw.githubusercontent.com/roninjin10/agentvibe/69cec89fc1cc692ca13601af92d3b02a2dbd1a60/src/lowering.d.mts -o src/lowering.ts
```

When upgrading the pin, review the diff and update the SHA-256 in [the lowering test](test/lowering.test.mjs). Run `npm test` to check the copy offline, typecheck the public API and verify source spans.

## Tested examples

<!-- smithers:examples -->
- Running `ethvibe prompt` prints the agent guide from SKILL.md. [Test](https://github.com/roninjin10/ethvibe/blob/main/test/docs.test.mjs#L10)
- The ERC-20 example gives transfer selector 0xa9059cbb and places balances in slot 1. [Test](https://github.com/roninjin10/ethvibe/blob/main/test/docs.test.mjs#L14)
<!-- tests ce261286399acc6535ee73a24739d10f09b02f2d180310bc49048279a18c8d39 -->
<!-- /smithers:examples -->

[Refresh these examples](https://github.com/smithersai/action/blob/40d0826e9f0fab38e189aa64ab8fa6a25af23303/docs/README.md) after changing the tests.

## Lowering benchmark

From a checkout with Node 26.15.1, run `npm ci` once, then
`npm run --silent bench`. Each sample calls `lower()` from `ethvibe/compiler` on
6 checked-in examples. The benchmark reads the files before timing and
doesn't run the generated programs.

Run `npm run --silent bench -- --check` for one pass without warmups or timing
samples. Both commands verify the output digest and reject two declarations for
the same storage slot (ET1001 at 3). The JSON names the failing input in
`rejected`. A missing or unexpected diagnostic stops the run.

The full benchmark reports import plus the first pass (`firstMs` and `firstCpuMs`),
then 31 whole-corpus wall times after 15 warmups, with median and p95 in
milliseconds. Compare runs on the same machine and Node version with matching
input and output hashes. Every pass checks the generated output outside the
timer. If it changes intentionally, review the code and source mappings before
updating the expected digest in [the benchmark](bench/lower.mjs).
