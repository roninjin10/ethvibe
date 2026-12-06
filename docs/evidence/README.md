# Execution evidence

Generated from the public tree inside a fresh Cloudflare container with Node 24. Reproduce with `npm ci` and `bash test/evidence.sh`. Timing and compiler paths may vary.

* [Native VIP-83 probe](vip83.txt) runs without the adapter, showing the missing JS import, rejected configuration and mixed-base result.
* [Diagnostics](diagnostics.txt) lists actual failures by source line, including the approval/transfer selector swap and escaping revert.
* [ERC-20 metadata](erc20.json) contains computed selectors, event topics and storage.
* [Test run](tests.txt) includes strict TypeScript consumer checking, the pure lowerer, real compiler failures, ABI, models and bytecode.

The [workflow](../../.github/workflows/ci.yml) also verifies the complete example set and installs a packed tarball in a new project. See [runs on main](https://github.com/roninjin10/ethvibe/actions/workflows/ci.yml?query=branch%3Amain).
