import assert from "node:assert/strict";
import test from "node:test";
import { lower } from "ethvibe/compiler";

const widths = {
  Hex: undefined,
  Bytes4: 4,
  Selector: 4,
  Bytes16: 16,
  Address: 20,
  Bytes32: 32,
  Hash: 32,
};

// Buffer silently truncates incomplete or invalid input. A round trip must
// consume every digit, including leading zeroes, before we check byte width.
function accepts(value, width) {
  if (!value.startsWith("0x")) return false;
  const body = value.slice(2);
  const bytes = Buffer.from(body, "hex");
  return (
    bytes.toString("hex") === body.toLowerCase() &&
    (width === undefined || bytes.length === width)
  );
}

function check(brand, width, value, literal = JSON.stringify(value)) {
  const expected = accepts(value, width) ? [] : [["ET1003", 1]];
  for (const suffix of ["", ".unsafe"]) {
    const source = `${brand}${suffix}(${literal})`;
    const { diagnostics } = lower({ fileName: "literal.eth", source });
    assert.deepEqual(
      diagnostics.map(({ code, line }) => [code, line]),
      expected,
      source,
    );
  }
}

test("hex constructors require a lowercase prefix and the declared byte width", () => {
  const digits = "aB".repeat(33);
  for (const [brand, width] of Object.entries(widths))
    for (const prefix of ["", "0x", "0X"])
      for (let n = 0; n <= digits.length; n++)
        check(brand, width, prefix + digits.slice(0, n));
});

test("escaped ASCII in the first or last nibble is decoded before validation", () => {
  for (const [brand, width] of Object.entries(widths)) {
    const remaining = 2 * (width ?? 2) - 1;
    const tail = "0".repeat(remaining);
    const head = "F".repeat(remaining);
    for (let i = 0; i < 128; i++) {
      const char = String.fromCharCode(i);
      const escape = "\\x" + i.toString(16).padStart(2, "0");
      check(brand, width, "0x" + char + tail, "`0x" + escape + tail + "`");
      check(brand, width, "0x" + head + char, "`0x" + head + escape + "`");
    }
  }
});
