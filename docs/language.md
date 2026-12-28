# EthVibe language reference

EthVibe is a line-preserving front end for VibeLang 0.0.16. It follows the [Ethereum stack design](https://github.com/smithersai/vibelang/blob/vibe/docs/user/src/vibelang-features/vibe-a-lang.md) and the proposed [VIP-84 lowerer interface](https://github.com/smithersai/vibelang/blob/vibe/docs/design/vips/0084-project-file-types.md). Native extension registration remains a proposal.

## 1. Global domain types

[brands.vibe](../src/brands.vibe) uses real [VIP-83](https://github.com/smithersai/vibelang/blob/vibe/docs/design/vips/0083-brand-declarations.md) declarations. Names occupy both type and value space.

| Representation | Brands and boundaries |
| --- | --- |
| string | Hex is an even number of hex digits after lowercase 0x. Address, Bytes4, Bytes16 and Bytes32 require exactly 20, 4, 16 and 32 bytes. |
| nominal subtype | Hash requires Bytes32. Selector requires Bytes4. Widening to the parent is implicit. |
| Uint8Array | Bytes retains the same array reference. |
| bigint | Wei, Gwei and BlockNumber are nonnegative. ChainId is positive. Slot and Uint256 are in [0, 2²⁵⁶). Uint8 is in [0, 255]. BasisPoints is in [0, 10000]. |

```ts
export function owner(raw: unknown): Address | undefined {
  if (raw is Address) return raw
  return undefined
}
export effect function parse(n: bigint): Uint256!Brand.BrandError {
  return try Uint256(n)
}
```

A successful construction keeps the underlying primitive or array. Refined constructors run predicates and return Effects. Nominal calls are identity functions. Only the value representation is wrapper-free. Validation, Effects and ABI encoding still do work. Arithmetic returns ordinary bigint, so revalidate the result. Negative amounts and invalid widths fail at runtime when the value is dynamic.

### Observed release behavior

* Native cross-module lookup works for exported global declarations. Emitted JS can omit their imports. The CLI stages explicit imports and schema predicate constants, keeping each source line in place. Directly naming an imported brand as a schema field produced EK2109 in the release.
* In a consuming ESM package, put `{"vibe":{"globalBrands":["./domain.vibe"]}}` in **ethvibe.json**. The CLI registers top-level exported brand declarations in those files alongside its own. Use self-contained modules with unique basenames. The CLI promotes plain exported brands in its temporary copy. Native tsconfig rejects the option with EK3007. Arbitrary barrel re-exports are outside this adapter.
* EK8301 rejects nominal narrowing, EK8302 default exports, EK8303 incomplete or generic declarations, EK8304 impure predicates, EK8305 duplicate globals and EK8306 invalid composition operands. The mixed-base intersection probe passed unexpectedly. Do not depend on EK8306 to catch all incompatible bases. See [raw results](evidence/vip83.txt) and the [release tests](https://github.com/smithersai/vibelang/blob/v0.0.16/typescript/tsc/internal/vibelang/brand_test.go).

## 2. ABI primitives

```ts
signature transfer(to: Address, value: Uint256)
topic Transfer(from: Address, to: Address, value: Uint256)
```

The first declaration exports the first four bytes of Ethereum Keccak-256 over the canonical UTF-8 signature. The second exports the full digest. Parameter names and indexing never enter the signature. Both forms work in .abi and .eth. Import a sibling with `import { transfer } from "./token.abi.vibe"`. The CLI follows sibling .abi.vibe and .eth.vibe imports. Use unique basenames across an invocation.

| Domain | Solidity ABI |
| --- | --- |
| Address | address |
| Bytes4, Selector | bytes4 |
| Bytes16 | bytes16 |
| Bytes32, Hash | bytes32 |
| Bytes, Hex | bytes |
| Uint8, BasisPoints | uint8, uint16 |
| Wei, Gwei, Uint256, ChainId, BlockNumber, Slot | uint256 |
| boolean, string | bool, string |

The generic `encode(types, values)` and `decode(types, data)` in `ethvibe/abi` use ethers v6 AbiCoder. They also take Solidity tuple strings such as `tuple(uint256,string)` and arrays. Decoding re-encodes to reject trailing bytes or noncanonical layouts. Generated functions use the table above with one return value. Encoding checks brands, decoding checks the selector and reconstructs the result domain. Typed calldata carries a phantom selector, so even equal argument lists cannot silently swap method encodings. Raw Hex from a transport is checked at runtime.

## 3. Contracts and protocols

Start top-level declarations on separate lines. Within a block, use a newline or a semicolon between members. Write fields separated by commas or semicolons. Expressions remain ordinary VibeLang.

```ts
contract Asset {
  event Deposit { owner: indexed Address; amount: Wei }
  revert TooSmall { minimum: Wei }
  storage slot 0 supply: Wei
  storage mapping slot 1 balances: Address => Wei
  view fn balance(owner: Address) -> Wei
  write fn deposit(n: Wei) -> Uint256 ! TooSmall
}
protocol Portfolio {
  uses asset: Asset
  view fn total() -> Wei
}
```

* Each block emits an ABI constant, a service such as AssetClient, a revert union, named schema errors and an object with functions, topics, storage and connect. Keep revert names unique in a module. Use `! A | B` for multiple expected errors, listing each name once per method. Overloaded function and event names are rejected.
* `PortfolioProtocol.Shape` contains `self: PortfolioClient.Shape` and `asset: AssetClient.Shape`. Each `uses` name must be unique within its protocol. The compiler reserves `self` for the protocol's own client. Supply implementations through Effect.provideService. See [ENS resolution](../examples/ens.eth) and [multicall reads](../examples/vault.eth).
* `Asset.storage.supply` is a Slot. `Asset.storage.balances(owner)` hashes the ABI encoding of the key and base slot. Additional arrows nest mappings. Only static keys are supported. Layout is explicit, with whole slots and no inferred Solidity packing.
* Methods are signatures. Put implementation logic in a model or EVM runtime bytecode. A view uses eth_call and a write uses send. A successful write returns the decoded method result. Known revert bytes become schema errors. A caller can propagate, recover or explicitly terminate an error. Declaring a failure-free boundary while propagating a revert triggers EK9201. Unexpected selectors, undeclared failures and malformed RPC results are defects.
* `fork candidate = base` copies an EvmState's storage, deployment table and logs. Handlers are shared functions. Keep mutable model state inside the frame.

## Provider semantics

`local(new EvmState())` wraps synchronous handlers. Deploy with an address, ABI and method table. Read and write slots through the supplied frame. Calls stage writes and logs, publish only after successful result encoding, and discard the journal on revert. Returning a Promise or thenable causes a defect and discards all staged changes. Returning a synchronous `false` from a boolean write still commits. Static handlers cannot write or emit. Models demonstrate accounting and swap formulas and omit production token custody, access controls and fees beyond those explicitly modeled.

Clients accept a declared revert only when re-encoding its decoded fields reproduces the complete payload. Trailing bytes and noncanonical words cause defects, even when the error selector matches.

`await bytecode([{ address, code }])` from `ethvibe/bytecode` installs **runtime** code into EthereumJS's in-memory state. Pass its provider to the same connect method. Each runCall has a 10,000,000 gas limit. Calls and storage reads serialize around checkpoints. The provider rolls back eth_call and failures, and retains successful sends and logs. This is a local call simulation with a mock blockchain. It does not sign, broadcast, mine or synchronize public chain state.

## Commands and diagnostics

Use `ethvibe lower` for the pure transformation, `selectors` for contract and protocol metadata, `check` for static checks plus real Vibe --noEmit, `build` for checked output and `prompt` for agent guidance. The CLI stages source in a temporary directory beneath the working directory. Use a Node 26.15.1 or newer ESM project with dependencies installed. A build writes JS, .d.ts and .d.vibe.ts files and supporting runtime modules in dist. Single-block ABI files use `name.eth.abi.json`, multiple blocks use `name.eth.Block.abi.json`.

`lower({fileName, source})` from `ethvibe/compiler` returns code, diagnostics and copied source segments, synchronously without I/O. Copied lines keep 1-based columns. Generated declarations map by line. The command-line adapter handles global imports and normalizes declaration paths. Fix dialect errors before running the downstream checker.

| Code | Cause |
| --- | --- |
| ET1001 | Equivalent slot indices within a block |
| ET1002 | Equal four-byte selectors within a block |
| ET1003 | Invalid declaration, unsupported type or malformed direct hex constructor literal |
| ET1004 | A view attempts a body, storage mutation or event emission |
| ET1005 | Error missing from the declaring block |
| ET1006 | Literal Uint8 or BasisPoints outside its range |

Literal checks recognize direct constructor and .unsafe calls. They interpret escapes in strings and templates without substitutions, so `Hex("0x\x31\x32")` checks the value `0x12`. Computed expressions still go through VIP-83 validation. See [the negative corpus](../test/fixtures) and [captured diagnostics](evidence/diagnostics.txt).

## Tested examples

<!-- smithers:examples -->
- Running `ethvibe prompt` prints the agent guide from SKILL.md. [Test](https://github.com/roninjin10/ethvibe/blob/main/test/docs.test.mjs#L10)
- The ERC-20 example gives transfer selector 0xa9059cbb and places balances in slot 1. [Test](https://github.com/roninjin10/ethvibe/blob/main/test/docs.test.mjs#L14)
<!-- tests ce261286399acc6535ee73a24739d10f09b02f2d180310bc49048279a18c8d39 -->
<!-- /smithers:examples -->
