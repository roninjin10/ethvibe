// Handlers see decoded ABI arguments and a transaction-local storage journal.
import { ERC20 } from "../dist/erc20.eth.js";
import { Vault, Router } from "../dist/vault.eth.js";
import { Registry, Resolver } from "../dist/ens.eth.js";

export function token(state, to, owner, supply) {
  const { balances, allowances, totalSupply } = ERC20.storage;
  state.seed(to, totalSupply, supply);
  state.seed(to, balances(owner), supply);
  function move(ctx, from, dest, n) {
    const have = ctx.read(balances(from));
    if (have < n) ctx.revert("InsufficientBalance", have, n);
    ctx.write(balances(from), have - n);
    ctx.write(balances(dest), ctx.read(balances(dest)) + n);
    ctx.emit("Transfer", from, dest, n);
    return true;
  }
  state.deploy(to, ERC20.abi, {
    balanceOf: (ctx, a) => ctx.read(balances(a)),
    allowance: (ctx, a, b) => ctx.read(allowances(a, b)),
    approve(ctx, b, n) {
      ctx.write(allowances(ctx.sender, b), n);
      ctx.emit("Approval", ctx.sender, b, n);
      return true;
    },
    transfer: (ctx, b, n) => move(ctx, ctx.sender, b, n),
    transferFrom(ctx, a, b, n) {
      const slot = allowances(a, ctx.sender),
        limit = ctx.read(slot);
      if (limit < n) ctx.revert("InsufficientAllowance", limit, n);
      if (limit !== (1n << 256n) - 1n) ctx.write(slot, limit - n);
      return move(ctx, a, b, n);
    },
  });
}

export function vault(state, to) {
  const { assets, supply, shares } = Vault.storage;
  state.deploy(to, Vault.abi, {
    totalAssets: (ctx) => ctx.read(assets),
    totalSupply: (ctx) => ctx.read(supply),
    deposit(ctx, n, owner) {
      const a = ctx.read(assets),
        s = ctx.read(supply);
      const minted = s === 0n ? n : (n * s) / a;
      ctx.write(assets, a + n);
      ctx.write(supply, s + minted);
      ctx.write(shares(owner), ctx.read(shares(owner)) + minted);
      return minted;
    },
  });
}

export function router(state, to, x, y) {
  const { reserveIn, reserveOut } = Router.storage;
  state.seed(to, reserveIn, x);
  state.seed(to, reserveOut, y);
  state.deploy(to, Router.abi, {
    swap(ctx, n, min) {
      const a = ctx.read(reserveIn),
        b = ctx.read(reserveOut);
      const out = (n * 997n * b) / (a * 1000n + n * 997n);
      if (out < min) ctx.revert("SlippageExceeded", out, min);
      ctx.write(reserveIn, a + n);
      ctx.write(reserveOut, b - out);
      ctx.emit("Swap", ctx.sender, n, out);
      return out;
    },
  });
}

export function ens(state, registry, resolver, node) {
  state.seed(registry, Registry.storage.resolvers(node), BigInt(resolver));
  const address = (n) => "0x" + n.toString(16).padStart(40, "0");
  state.deploy(registry, Registry.abi, {
    resolver: (ctx, key) => address(ctx.read(Registry.storage.resolvers(key))),
  });
  state.deploy(resolver, Resolver.abi, {
    addr: (ctx, key) => address(ctx.read(Resolver.storage.records(key))),
    setAddr(ctx, key, owner) {
      ctx.write(Resolver.storage.records(key), BigInt(owner));
      return true;
    },
  });
}
