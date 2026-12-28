import {
  AbiCoder,
  Interface,
  id,
  keccak256,
  toBeHex,
  getBytes,
  namehash,
} from "ethers";
import { Effect } from "effect";
import * as B from "./brands.vibe";

const coder = AbiCoder.defaultAbiCoder();
export function encode(
  types: readonly string[],
  values: readonly unknown[],
): B.Hex {
  return B.Hex.unsafe(coder.encode(types, values));
}
export function decode(types: readonly string[], data: B.Hex): unknown[] {
  const result = coder.decode(types, data).toArray(true);
  if (encode(types, result) !== data.toLowerCase())
    throw Error("Noncanonical ABI data");
  return result;
}
export const hash = (bytes: Uint8Array | B.Hex) =>
  B.Hash(B.Bytes32.unsafe(keccak256(bytes)));
export const nodeHash = (name: string) =>
  B.Hash(B.Bytes32.unsafe(namehash(name)));
export function mapping(slot: B.Slot, type: string, key: unknown): B.Slot {
  return B.Slot.unsafe(BigInt(hash(encode([type, "uint256"], [key, slot]))));
}
export function checked(type: string, value: unknown): unknown {
  if (type === "boolean" || type === "string") {
    if (typeof value !== type) throw Error("Expected " + type);
    return value;
  }
  if (type === "Bytes" && typeof value === "string")
    return B.Bytes.unsafe(getBytes(value));
  if (type === "Hash") return B.Hash(B.Bytes32.unsafe(String(value)));
  if (type === "Selector") return B.Selector(B.Bytes4.unsafe(String(value)));
  const guard = B[type as keyof typeof B];
  if (!guard || !("is" in guard) || !guard.is(value))
    throw Error("Invalid " + type);
  return value;
}
// Optional phantom field accepts raw Hex from RPC while retaining the
// selector of calldata produced by an encoder, without allocating a wrapper.
export type Calldata<S extends string> = B.Hex & { readonly __ethSelector?: S };
export function codec<Args extends unknown[], R, S extends string>(
  expected: S,
  signature: string,
  inputs: string[],
  output: string,
  result: string,
) {
  if (expected !== id(signature).slice(0, 10))
    throw Error("Signature/selector mismatch");
  const selector = B.Selector(B.Bytes4.unsafe(expected)) as B.Selector & S;
  const types = signature
    .slice(signature.indexOf("(") + 1, -1)
    .split(",")
    .filter(Boolean);
  return {
    selector,
    encode(...args: Args): Calldata<S> {
      return B.Hex.unsafe(
        selector +
          encode(
            types,
            args.map((v, i) => checked(inputs[i], v)),
          ).slice(2),
      );
    },
    decode(data: Calldata<S>): Args {
      if (data.slice(0, 10).toLowerCase() !== selector)
        throw Error("Wrong selector");
      return decode(types, B.Hex.unsafe("0x" + data.slice(10))).map((v, i) =>
        checked(inputs[i], v),
      ) as Args;
    },
    result(data: B.Hex): R {
      return checked(result, decode([output], data)[0]) as R;
    },
  };
}

export type Log = {
  address: B.Address;
  topics: readonly string[];
  data: string;
};
export type Frame = {
  sender: B.Address;
  read(slot: B.Slot): bigint;
  write(slot: B.Slot, value: bigint): void;
  emit(name: string, ...args: unknown[]): void;
  revert(name: string, ...args: unknown[]): never;
};
type Handler = (ctx: Frame, ...args: any[]) => unknown;
type Deployment = { abi: Interface; handlers: Record<string, Handler> };
function requireSynchronous(result: unknown) {
  if (
    result !== null &&
    (typeof result === "object" || typeof result === "function") &&
    "then" in result &&
    typeof result.then === "function"
  ) {
    // Observe late rejections even though this transaction has already failed.
    void Promise.resolve(result).catch(() => {});
    throw Error("Model handlers must be synchronous");
  }
}
class Reverted {
  constructor(readonly data: B.Hex) {}
}
const key = (to: B.Address, slot: B.Slot) => to.toLowerCase() + ":" + slot;

// Each synchronous transaction owns a write set. Publish only after encoding succeeds.
export class EvmState {
  private contracts = new Map<string, Deployment>();
  private storage = new Map<string, bigint>();
  readonly logs: Log[] = [];
  fork(): EvmState {
    const child = new EvmState();
    child.contracts = new Map(this.contracts);
    child.storage = new Map(this.storage);
    child.logs.push(
      ...this.logs.map((log) => ({ ...log, topics: [...log.topics] })),
    );
    return child;
  }
  deploy(
    to: B.Address,
    abi: readonly object[],
    handlers: Record<string, Handler>,
  ) {
    this.contracts.set(to.toLowerCase(), { abi: new Interface(abi), handlers });
  }
  seed(to: B.Address, slot: B.Slot, value: bigint) {
    this.storage.set(key(to, slot), B.Uint256.unsafe(value));
  }
  word(to: B.Address, slot: B.Slot) {
    return B.Bytes32.unsafe(toBeHex(this.storage.get(key(to, slot)) ?? 0n, 32));
  }
  execute(
    to: B.Address,
    sender: B.Address,
    data: B.Hex,
    commit: boolean,
  ): Effect.Effect<B.Hex, B.Hex> {
    return Effect.suspend(() => {
      const contract = this.contracts.get(to.toLowerCase());
      if (!contract) throw Error("Undeployed contract");
      const { abi, handlers } = contract;
      const tx = abi.parseTransaction({ data });
      if (!tx || !Object.hasOwn(handlers, tx.name)) throw Error("Unknown call");
      const writes = new Map<string, bigint>(),
        logs: Log[] = [];
      const mutable = () => {
        if (tx.fragment.constant) throw Error("Static call violation");
      };
      const ctx: Frame = {
        sender,
        read: (slot) =>
          writes.get(key(to, slot)) ?? this.storage.get(key(to, slot)) ?? 0n,
        write(slot, n) {
          mutable();
          writes.set(key(to, slot), B.Uint256.unsafe(n));
        },
        emit(name, ...args) {
          mutable();
          logs.push({
            address: to,
            ...abi.encodeEventLog(abi.getEvent(name)!, args),
          });
        },
        revert(name, ...args) {
          throw new Reverted(B.Hex.unsafe(abi.encodeErrorResult(name, args)));
        },
      };
      try {
        const result = handlers[tx.name](ctx, ...tx.args);
        requireSynchronous(result);
        const out = B.Hex.unsafe(
          abi.encodeFunctionResult(tx.fragment, [result]),
        );
        if (commit) {
          for (const [k, v] of writes) this.storage.set(k, v);
          this.logs.push(...logs);
        }
        return Effect.succeed(out);
      } catch (e) {
        if (e instanceof Reverted) return Effect.fail(e.data);
        throw e;
      }
    });
  }
}
type Transport = (
  to: B.Address,
  from: B.Address,
  data: B.Hex,
) => Effect.Effect<B.Hex, B.Hex>;
type Factory = (...args: any[]) => Error;
export function method<
  A extends unknown[],
  R,
  S extends string,
  F extends Record<string, Factory>,
>(
  target: B.Address,
  sender: B.Address,
  send: Transport,
  fn: ReturnType<typeof codec<A, R, S>>,
  abi: readonly object[],
  errors: F,
  types: Record<string, readonly string[]> = {},
) {
  const iface = new Interface(abi);
  return (...args: A): Effect.Effect<R, ReturnType<F[keyof F]>> =>
    Effect.suspend(() =>
      send(target, sender, fn.encode(...args)).pipe(
        Effect.map(fn.result),
        Effect.mapError((data) => {
          const parsed = iface.parseError(data);
          if (!parsed || !Object.hasOwn(errors, parsed.name))
            throw Error("Undeclared revert " + data);
          if (
            iface.encodeErrorResult(parsed.fragment, parsed.args) !==
            data.toLowerCase()
          )
            throw Error("Noncanonical ABI revert data");
          const names = types[parsed.name];
          const fields = names
            ? parsed.args.toArray().map((v, i) => checked(names[i], v))
            : parsed.args;
          return errors[parsed.name](...fields) as ReturnType<F[keyof F]>;
        }),
      ),
    );
}
