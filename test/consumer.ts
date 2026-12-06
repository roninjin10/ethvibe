import {
  ERC20,
  type ERC20Client,
  InsufficientBalance,
} from "../dist/erc20.eth.js";
import {
  Address,
  Uint256,
  Wei,
  type Selector,
  type Hex,
} from "../dist/brands.js";
import { Effect } from "effect";
const owner = Address.unsafe("0x" + "11".repeat(20));
const n = Uint256.unsafe(1n);
const sel: Selector = ERC20.functions.transfer.selector;
const encoded: Hex = ERC20.functions.transfer.encode(owner, n);
const [to, value]: [Address, Uint256] =
  ERC20.functions.transfer.decode(encoded);
export function transfer(client: ERC20Client.Shape) {
  const pending: Effect.Effect<boolean, InsufficientBalance> = client.transfer(
    to,
    value,
  );
  // @ts-expect-error Wei is not a token amount
  client.transfer(owner, Wei.unsafe(1n));
  // @ts-expect-error caller must retain or eliminate the failure channel
  const wrong: Effect.Effect<boolean> = pending;
  // @ts-expect-error plain strings cannot be Selectors
  const raw: Selector = "0xa9059cbb";
  return Effect.catch(pending, (err) => Effect.succeed(err.need > err.have));
}

// @ts-expect-error same arguments, different selector
ERC20.functions.transfer.decode(ERC20.functions.approve.encode(owner, n));
const transferSelector: Selector & "0xa9059cbb" =
  ERC20.functions.transfer.selector;
