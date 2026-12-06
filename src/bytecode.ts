import { createEVM } from "@ethereumjs/evm";
import { Account, createAddressFromString as address } from "@ethereumjs/util";
import { getBytes, hexlify, toBeHex, zeroPadValue } from "ethers";
import { Effect } from "effect";
import * as B from "./brands.vibe";
import type { EthProvider } from "./runtime.vibe";
import type { Log } from "./state.js";

// Install runtime bytecode directly. This provider has no network or mining loop.
export async function bytecode(
  contracts: readonly { address: B.Address; code: B.Hex }[],
) {
  const { stateManager: db } = await createEVM();
  for (const c of contracts) {
    const to = address(c.address);
    await db.putAccount(to, new Account());
    await db.putCode(to, getBytes(c.code));
  }
  const logs: Log[] = [];
  // Serialize checkpoints even for concurrent try.all reads.
  let tail = Promise.resolve();
  function exclusive<T>(work: () => Promise<T>) {
    const pending = tail.then(work);
    tail = pending.then(
      () => {},
      () => {},
    );
    return pending;
  }
  const execute =
    (send: boolean) => (to: B.Address, from: B.Address, data: B.Hex) =>
      Effect.promise(() =>
        exclusive(async () => {
          const evm = await createEVM({ stateManager: db });
          db.originalStorageCache.clear();
          await db.checkpoint();
          let publish = false;
          try {
            const { execResult: r } = await evm.runCall({
              to: address(to),
              caller: address(from),
              data: getBytes(data),
              gasLimit: 10000000n,
            });
            const value = B.Hex.unsafe(hexlify(r.returnValue));
            const staged = (r.logs ?? []).map(([emitter, topics, bytes]) => ({
              address: B.Address.unsafe(hexlify(emitter)),
              topics: topics.map((x) => hexlify(x)),
              data: hexlify(bytes),
            }));
            if (send && !r.exceptionError) {
              await db.commit();
              publish = true;
              logs.push(...staged);
            }
            return { value, failed: !!r.exceptionError };
          } finally {
            if (!publish) await db.revert();
          }
        }),
      ).pipe(
        Effect.flatMap(({ value, failed }) =>
          failed ? Effect.fail(value) : Effect.succeed(value),
        ),
      );
  const provider: EthProvider.Shape = {
    send: execute(true),
    eth_call: execute(false),
    eth_getStorageAt: (to, slot) =>
      Effect.promise(() =>
        exclusive(async () => {
          const raw = await db.getStorage(
            address(to),
            getBytes(toBeHex(slot, 32)),
          );
          return B.Bytes32.unsafe(zeroPadValue(raw, 32));
        }),
      ),
  };
  return { provider, logs };
}
