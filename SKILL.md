---
name: ethvibe
description: Write, check, build and simulate .eth and .abi modules with EthVibe on VibeLang 0.0.16 and Effect 4.
---

# Working with EthVibe

Use Node 26.15.1. In the repository run `npm ci`, then `node bin/ethvibe.mjs` with the commands below. In an installed ESM project use the `ethvibe` executable. Read [the language reference](docs/language.md) and start from [ERC-20](examples/erc20.eth).

1. Declare one top-level form per line. Keep expressions in Vibe. Use `signature` and `topic` for shared ABI constants, `contract` for interfaces and `protocol` with `uses` for dependent clients.
2. Choose brands at the boundary. Use `if (x is Address)` and `try Uint256(n)` for untrusted data. Construct a Hash from Bytes32, a Selector from Bytes4. Reserve `.unsafe` for verified constants. Keep fee rates in bigint BasisPoints and explicitly convert monetary units.
3. Write explicit storage slots. Mark indexed fields and declare every revert before relying on it. Run `selectors file.eth` and compare to the intended ABI. Check storage against the target implementation.
4. Run `check file.eth` and inspect `lower file.eth` to debug generated signatures. Preserve the error channel or handle a revert in effect code. Never silence a mismatch with a cast.
5. Run `build file.eth`. Import emitted bindings from `./dist/file.eth.js`. Connect the client to a local model or installed runtime bytecode. Test calldata, return data, event topics, post-state, revert payloads and rollback. Batch independent reads with `try.all`.
6. In this repository run `npm run check`, `npm test`, and `bash test/package.sh`. Regenerate evidence with `bash test/evidence.sh` after relevant changes.

Keep `vibe.globalBrands` in ethvibe.json. The pinned upstream compiler rejects that key in tsconfig.json. Generated JS and declaration files belong in dist.
