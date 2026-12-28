import { test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import { AbiCoder, getAddress, id } from "ethers";
import { encode, decode, codec } from "../dist/state.js";

const SEED = 0x3c8ac885;
let state = SEED;
// Numerical Recipes LCG; only the better-distributed high bits are used.
const below = (n) => {
  state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
  return Math.floor((state / 2 ** 32) * n);
};
const pick = (xs) => xs[below(xs.length)];
const hex = (size) =>
  Array.from({ length: size }, () =>
    below(256).toString(16).padStart(2, "0"),
  ).join("");
const word = (n) => BigInt.asUintN(256, n).toString(16).padStart(64, "0");
const pad = (s) => s.padEnd(Math.ceil(s.length / 64) * 64, "0");
const blob = (s) => word(BigInt(s.length / 2)) + pad(s);

// Independent head/tail layout. Offsets are relative to this sequence.
function sequence(nodes, values) {
  const parts = nodes.map((node, i) => node.enc(values[i]));
  let offset = parts.reduce(
    (n, part, i) => n + (nodes[i].dynamic ? 32 : part.length / 2),
    0,
  );
  let head = "",
    tail = "";
  parts.forEach((part, i) => {
    if (!nodes[i].dynamic) return void (head += part);
    head += word(BigInt(offset));
    tail += part;
    offset += part.length / 2;
  });
  return head + tail;
}
const integer = (bits, signed) => ({
  type: (signed ? "int" : "uint") + bits,
  gen() {
    const raw = pick([0n, 1n, -1n, 1n << BigInt(bits - 1), BigInt("0x" + hex(32))]);
    return signed ? BigInt.asIntN(bits, raw) : BigInt.asUintN(bits, raw);
  },
  enc: word,
});
const leaves = [
  ...[8, 128, 256].flatMap((n) => [integer(n, false), integer(n, true)]),
  { type: "bool", gen: () => !!below(2), enc: (v) => word(v ? 1n : 0n) },
  {
    type: "address",
    gen: () => getAddress("0x" + hex(20)),
    enc: (v) => word(BigInt(v)),
  },
  ...[1, 4, 32].map((n) => ({
    type: "bytes" + n,
    gen: () => "0x" + hex(n),
    enc: (v) => pad(v.slice(2)),
  })),
  {
    type: "bytes",
    dynamic: true,
    gen: () => "0x" + hex(pick([0, 1, 31, 32, 33, 64])),
    enc: (v) => blob(v.slice(2)),
  },
  {
    type: "string",
    dynamic: true,
    gen: () => pick(["", "a", "Ξ", "😀"]).repeat(pick([1, 8, 16, 17])),
    enc: (v) => blob(Buffer.from(v).toString("hex")),
  },
];
function node(depth) {
  const kind = depth ? below(5) : 0;
  if (kind < 2) return pick(leaves);
  if (kind === 4) {
    const items = [node(depth - 1), node(depth - 1)];
    return {
      type: `tuple(${items.map((x) => x.type)})`,
      dynamic: items.some((x) => x.dynamic),
      gen: () => items.map((x) => x.gen()),
      enc: (v) => sequence(items, v),
    };
  }
  const item = node(depth - 1),
    fixed = kind === 3;
  return {
    type: item.type + (fixed ? "[2]" : "[]"),
    dynamic: !fixed || item.dynamic,
    gen: () => Array.from({ length: fixed ? 2 : below(4) }, () => item.gen()),
    enc: (v) =>
      (fixed ? "" : word(BigInt(v.length))) + sequence(v.map(() => item), v),
  };
}

test("generated ABI trees match an independent layout and reject changed lengths", () => {
  for (let i = 0; i < 160; i++) {
    const nodes = Array.from({ length: 1 + below(4) }, () => node(3));
    const types = nodes.map((x) => x.type),
      values = nodes.map((x) => x.gen());
    const label = `seed=${SEED} case=${i} ${inspect({ types, values }, { depth: null })}`;
    const expected = "0x" + sequence(nodes, values);
    assert.equal(encode(types, values), expected, label);
    assert.deepEqual(decode(types, expected), values, label);
    assert.throws(() => decode(types, expected.slice(0, -64)), undefined, label);
    assert.throws(() => decode(types, expected + word(0n)), /Noncanonical/, label);
  }
});

test("decode rejects noncanonical words and offsets that the ethers decoder accepts", () => {
  const a = blob("aa"),
    b = blob("bb");
  for (const [types, body, values] of [
    [["uint8"], word(256n), [0n]],
    [["int8"], word(255n), [-1n]],
    [["bool"], word(2n), [true]],
    [["bytes4"], "12345678".padEnd(63, "0") + "1", ["0x12345678"]],
    [["bytes"], word(32n) + a.slice(0, -1) + "1", ["0xaa"]],
    [["bytes"], word(64n) + word(0n) + a, ["0xaa"]],
    [["bytes", "bytes"], word(64n) + word(64n) + a, ["0xaa", "0xaa"]],
    [["bytes", "bytes"], word(128n) + word(64n) + b + a, ["0xaa", "0xbb"]],
  ]) {
    const data = "0x" + body;
    const loose = AbiCoder.defaultAbiCoder().decode(types, data).toArray(true);
    assert.deepEqual(loose, values);
    assert.throws(() => decode(types, data), /Noncanonical ABI data/, data);
  }
});

test("codec enforces brand bounds on arguments, calldata and results", () => {
  const signature = "probe(uint256,bytes,string,bool)";
  const types = ["uint256", "bytes", "string", "bool"];
  const brands = ["BasisPoints", "Bytes", "string", "boolean"];
  const selector = id(signature).slice(0, 10);
  const probe = codec(selector, signature, brands, "uint256", "BasisPoints");
  const args = [10000n, new Uint8Array([0, 171, 255]), "Ξ", true];
  const data = probe.encode(...args);
  assert.equal(data, selector + encode(types, args).slice(2));
  assert.deepEqual(probe.decode(data), args);
  assert.deepEqual(probe.decode("0x" + data.slice(2).toUpperCase()), args);
  assert.equal(probe.result("0x" + word(10000n)), 10000n);
  for (const n of [10001n, 2n ** 256n - 1n]) {
    const bad = [n, ...args.slice(1)];
    const wire = selector + encode(types, bad).slice(2);
    assert.throws(() => probe.encode(...bad), /Invalid BasisPoints/);
    assert.throws(() => probe.decode(wire), /Invalid BasisPoints/);
    assert.throws(() => probe.result("0x" + word(n)), /Invalid BasisPoints/);
  }
  assert.throws(() => probe.encode(1, ...args.slice(1)), /Invalid BasisPoints/);
  assert.throws(() => probe.encode(...args.slice(0, 3), 1), /Expected boolean/);
});
