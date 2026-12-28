import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync as read, existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { lower } from "../dist/compiler.js";
import { Interface } from "ethers";

test("VIP-84 line preservation and copied column segments", () => {
  const fileName = "examples/erc20.eth",
    source = read(fileName, "utf8");
  const o = lower({ fileName, source });
  assert.deepEqual(o.diagnostics, []);
  assert.equal(o.code.split("\n").length, source.split("\n").length);
  assert.match(o.code, /export service ERC20Client/);
  assert.match(o.code, /export schema error InsufficientBalance/);
  for (const { source: a, lowered: b } of o.segments) {
    assert.equal(a.line, b.line);
    assert.equal(
      source.split("\n")[a.line - 1],
      o.code.split("\n")[b.line - 1],
    );
  }
  const plain =
    'const contract = "view fn X"\nconst fn = { storage: 3 }\n// Address("0x12")\nconst protocol = () => fn.storage\n';
  assert.equal(lower({ fileName, source: plain }).code, plain);
});
test("independent ET diagnostics including a real cross-signature Keccak collision", () => {
  for (const [fixture, code, line] of [
    ["slot", 1, 3],
    ["selector", 2, 3],
    ["abi", 3, 1],
    ["hex", 3, 1],
    ["address", 3, 1],
    ["view", 4, 1],
    ["emit", 4, 1],
    ["revert", 5, 1],
    ["fee", 6, 1],
    ["byte", 6, 1],
  ]) {
    const fileName = "test/fixtures/bad-" + fixture + ".eth";
    const { diagnostics } = lower({ fileName, source: read(fileName, "utf8") });
    assert.ok(
      diagnostics.some((d) => d.code === "ET100" + code && d.line === line),
      fixture + " " + JSON.stringify(diagnostics),
    );
  }
});
test("real Vibe diagnostics match the original file, line and reason", () => {
  function check(names) {
    const r = spawnSync(
      process.execPath,
      [
        "bin/ethvibe.mjs",
        "check",
        ...names.split(" ").map((n) => "test/fixtures/bad-" + n + ".eth"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(r.status, 1);
    return r.stderr;
  }
  const errors =
    check("default generic") +
    check("brands call calldata composed nominal predicate global global2");
  const expected = [
    ["default", 1, "EK8302"],
    ["generic", 1, "EK8303"],
    ["composed", 4, "EK8306"],
    ["nominal", 2, "EK8301"],
    ["predicate", 1, "EK8304"],
    ["global", 1, "EK8305"],
    ["call", 6, "TS2345"],
    ["calldata", 7, "TS2345"],
    ["call", 7, "TS2339"],
    ["call", 11, "EK9201"],
  ];
  for (let l = 2; l <= 9; l++)
    expected.push(["brands", l, l === 8 ? "TS2345" : "TS2322"]);
  for (const [name, line, code] of expected)
    assert.ok(
      errors
        .split("\n")
        .some(
          (s) =>
            s.startsWith("test/fixtures/bad-" + name + ".eth(" + line + ",") &&
            s.includes("error " + code + ":"),
        ),
      errors,
    );
});
test("emitted ABI JSON and both declaration formats are consumable", () => {
  for (const name of ["erc20.eth", "vault.eth", "ens.eth", "token.abi"]) {
    for (const ext of ["js", "d.ts", "d.vibe.ts"])
      assert.ok(existsSync("dist/" + name + "." + ext));
  }
  const abi = new Interface(
    JSON.parse(read("dist/erc20.eth.abi.json", "utf8")),
  );
  assert.equal(abi.getFunction("transfer").selector, "0xa9059cbb");
  assert.equal(abi.getFunction("balanceOf").stateMutability, "view");
  assert.equal(abi.getEvent("Approval").inputs[0].indexed, true);
});
test("templates, regexes and contextual keywords keep TypeScript meaning", () => {
  const prefix = "const template = `hello ${1 + 1}`\nconst regex = /[{]/\n";
  const o = lower({
    fileName: "context.eth",
    source: prefix + "contract Q { view fn get() -> Wei }",
  });
  assert.deepEqual(o.diagnostics, []);
  assert.ok(o.code.startsWith(prefix));
  assert.match(o.code, /QClient/);
  const multi = lower({
    fileName: "bad.eth",
    source: "contract Q {\n view fn get() -> Wei\n { emit Transfer() }\n}",
  });
  assert.equal(multi.diagnostics[0].code, "ET1004");
});

test("templates and regexes remain opaque after ordinary declarations", () => {
  for (const first of [
    'const url = "https://example.test"',
    "const half = 4 / 2",
    "const rx = /=Uint8(256)/",
    "const text = `value ${1} Uint8(256)`",
  ]) {
    const source = [first, "/* line", "break */", "const n = Uint8(256)"].join(
      "\r\n",
    );
    const result = lower({ fileName: "mixed.eth", source });
    assert.deepEqual(
      result.diagnostics.map(({ code, line }) => [code, line]),
      [["ET1006", 4]],
    );
  }
});

test("escaped literals use their decoded values and keep original source spans", () => {
  const lines = [
    'const valid = Hex("0x\\x31\\x32")',
    "const template = Hex.unsafe(`0x\\u0041b`)",
    'const invalid = Hex("0x\\x67f")',
    "const odd = Hex(`0x\\u0061`)",
  ];
  const source = lines.join("\n");
  const { diagnostics, code, segments } = lower({
    fileName: "hex.eth",
    source,
  });
  assert.equal(code, source);
  assert.deepEqual(
    diagnostics.map(({ code, line }) => [code, line]),
    [
      ["ET1003", 3],
      ["ET1003", 4],
    ],
  );
  for (const [i, { source, lowered }] of segments.entries()) {
    assert.deepEqual(source, {
      line: i + 1,
      column: 1,
      length: lines[i].length,
    });
    assert.deepEqual(lowered, source);
  }
});

test("contextual declaration words can begin ordinary expressions", () => {
  const source = [
    "signature instanceof Object",
    "topic in (obj)",
    "contract as unknown",
    "protocol satisfies Shape",
    "fork instanceof (Object)",
  ].join("\n");
  const result = lower({ fileName: "expressions.eth", source });
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.code, source);
});

test("name conflicts point to the offending identifier in its own scope", () => {
  for (const [source, name] of [
    ["contract A { revert Bad {}\n  revert Bad { n: Uint8 } }", "Bad"],
    ["contract A { revert Bad {} }\ncontract B { revert Bad {} }", "Bad"],
    ["protocol P { uses asset: A\n  uses asset: B }", "asset"],
    ["protocol P {\n  uses self: A }", "self"],
    [
      "contract A { revert Bad {}\n  write fn f() -> boolean ! Bad | Bad }",
      "Bad",
    ],
  ]) {
    const { diagnostics } = lower({ fileName: "names.eth", source });
    const column = source.split("\n")[1].lastIndexOf(name) + 1;
    assert.deepEqual(
      diagnostics.map(({ code, line, column }) => [code, line, column]),
      [["ET1003", 2, column]],
      source,
    );
    assert.ok(diagnostics[0].message.includes(name));
  }
  const { diagnostics } = lower({
    fileName: "distinct.eth",
    source: `contract A {
  revert Bad {}
  revert Worse {}
  write fn f() -> boolean ! Bad | Worse
  write fn g() -> boolean ! Bad
}
protocol P { uses asset: A }
protocol Q { uses asset: A }`,
  });
  assert.deepEqual(diagnostics, []);
});

test("block members require a newline or semicolon", () => {
  for (const separator of ["\n", "; ", " "]) {
    const source =
      "contract Q { view fn a() -> boolean" +
      separator +
      "view fn b() -> boolean }";
    const { diagnostics } = lower({ fileName: "members.eth", source });
    if (separator === " ") {
      assert.equal(diagnostics.length, 1);
      assert.equal(diagnostics[0].code, "ET1003");
      assert.equal(diagnostics[0].column, source.lastIndexOf("view") + 1);
      assert.match(diagnostics[0].message, /newline or semicolon/);
    } else assert.deepEqual(diagnostics, []);
  }
});

test("function diagnostics distinguish a repeated signature from an overload", () => {
  for (const [type, code, message] of [
    ["Address", "ET1002", /Selector collision/],
    ["Uint256", "ET1003", /Overloaded names unsupported/],
  ]) {
    const { diagnostics } = lower({
      fileName: "overloads.eth",
      source: `contract Q {
  view fn get(owner: Address) -> Uint256
  view fn get(other: ${type}) -> Uint256
}`,
    });
    assert.equal(diagnostics.length, 1, JSON.stringify(diagnostics));
    assert.equal(diagnostics[0].code, code);
    assert.equal(diagnostics[0].line, 3);
    assert.match(diagnostics[0].message, message);
  }
});

test("ET1006 integer literal bounds are inclusive across literal spellings", () => {
  for (const [expression, rejected] of [
    ["Uint8(0)", false],
    ["Uint8(255)", false],
    ["Uint8(0xffn)", false],
    ["Uint8(256)", true],
    ["Uint8(0x1_00n)", true],
    ["Uint8(-1)", true],
    ["Uint8.unsafe(256)", true],
    ["BasisPoints(10_000n)", false],
    ["BasisPoints(10_001n)", true],
    ["codec.Uint8(256)", false],
  ]) {
    const { diagnostics } = lower({
      fileName: "bounds.eth",
      source: "\nconst value = " + expression + "\n",
    });
    assert.equal(
      diagnostics.some((d) => d.code === "ET1006" && d.line === 2),
      rejected,
      expression + " " + JSON.stringify(diagnostics),
    );
  }
});
