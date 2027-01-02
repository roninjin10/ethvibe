import assert from "node:assert/strict";
import test from "node:test";
import { compile } from "ethvibe/compiler";

const layout = (source) => compile({ fileName: "layout.eth", source });

test("each repeated slot is diagnosed regardless of spelling or storage kind", () => {
  // Give each spelling its expected decimal identity without parsing it.
  // The last two slots would alias if converted through a JS number.
  const choices = [
    ["0", "0x00"],
    ["9007199254740992", "0x20000000000000"],
    ["9007199254740993", "0x20000000000001"],
  ].flatMap(([decimal, hex]) =>
    [decimal, hex].flatMap((literal) => [
      { decimal, field: (name) => `storage slot ${literal} ${name}: Wei` },
      {
        decimal,
        field: (name) =>
          `storage mapping slot ${literal} ${name}: Address => Wei`,
      },
    ]),
  );

  // All 12³ ordered triples include both adjacent and nonadjacent repeats.
  for (const a of choices)
    for (const b of choices)
      for (const c of choices) {
        const fields = [a, b, c];
        const source = [
          "contract Ledger {",
          ...fields.map((entry, i) => entry.field("f" + i)),
          "}",
        ].join("\n");
        const slots = fields.map((entry) => entry.decimal);
        const expected = slots.flatMap((slot, i) =>
          slots.indexOf(slot) === i
            ? []
            : [["ET1001", i + 2, "Duplicate storage slot " + slot]],
        );
        const { diagnostics, blocks } = layout(source);
        assert.deepEqual(
          diagnostics.map(({ code, line, message }) => [code, line, message]),
          expected,
          source,
        );
        if (!expected.length)
          assert.deepEqual(
            blocks[0].storage,
            { f0: a.decimal, f1: b.decimal, f2: c.decimal },
            source,
          );
      }
});

const max = (1n << 256n) - 1n;

test("a contract and protocol can reuse the same field and maximum slot", () => {
  const { diagnostics, blocks } = layout(`contract A {
  storage slot 0x${"f".repeat(64)} amount: Wei
}
protocol P {
  storage mapping slot ${max} amount: Address => Wei
}`);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    blocks.map(({ name, storage }) => [name, storage]),
    [
      ["A", { amount: String(max) }],
      ["P", { amount: String(max) }],
    ],
  );
});

test("distinct slots cannot bind the same field in one block", () => {
  const { diagnostics } = layout(`protocol Ledger {
  storage slot 0 balances: Wei
  storage mapping slot 1 balances: Address => Wei
}`);
  assert.deepEqual(
    diagnostics.map(({ code, line }) => [code, line]),
    [["ET1003", 3]],
  );
  assert.match(diagnostics[0].message, /Duplicate storage name balances/);
});

test("slots immediately outside uint256 are rejected at the literal", () => {
  for (const literal of ["-1", String(max + 1n), "0x1" + "0".repeat(64)]) {
    const line = `  storage slot ${literal} amount: Wei`;
    const result = layout(`contract A {\n${line}\n}`);
    assert.deepEqual(
      result.diagnostics.map(({ code, line, column }) => [code, line, column]),
      [["ET1003", 2, line.indexOf(literal) + 1]],
      literal,
    );
  }
});

test("nested mappings reject the first dynamic key but permit dynamic values", () => {
  const dynamic = ["Bytes", "Hex", "string"];
  const types = [
    "Address",
    "Bytes4",
    "Selector",
    "Bytes16",
    "Bytes32",
    "Hash",
    "Uint8",
    "BasisPoints",
    "Wei",
    "Gwei",
    "Uint256",
    "ChainId",
    "BlockNumber",
    "Slot",
    "boolean",
    ...dynamic,
  ];
  // All 18³ key/key/value combinations in the language's ABI type table.
  for (const outer of types)
    for (const inner of types)
      for (const value of types) {
        const source = `contract Ledger {
  storage mapping slot 0 entries:
    ${outer} =>
    ${inner} => ${value}
}`;
        const { diagnostics, blocks } = layout(source);
        const first = [outer, inner].findIndex((type) =>
          dynamic.includes(type),
        );
        if (first === -1) {
          assert.deepEqual(diagnostics, [], source);
          assert.deepEqual(blocks[0].storage, { entries: "0" }, source);
        } else {
          assert.deepEqual(
            diagnostics.map(({ code, line, column }) => [code, line, column]),
            [["ET1003", 3 + first, 5]],
            source,
          );
          assert.match(
            diagnostics[0].message,
            /mapping keys must be static/i,
            source,
          );
        }
      }
});
