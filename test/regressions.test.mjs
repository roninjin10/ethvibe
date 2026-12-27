import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { Effect, Result } from "effect";
import { Interface } from "ethers";
import ts from "typescript";
import { lower } from "../dist/compiler.js";

const cli = path.resolve("bin/ethvibe.mjs");
// Stay below the checkout so staged and emitted modules resolve its packages.
function workspace(t, files) {
  const dir = fs.mkdtempSync(path.resolve(".ethvibe-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [name, source] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, source);
  }
  return dir;
}
function ethvibe(cwd, ...args) {
  return spawnSync(process.execPath, [cli, ...args], { cwd, encoding: "utf8" });
}

test("Bytes revert fields decode to Uint8Array in both providers", async (t) => {
  const dir = workspace(t, {
    "payload.eth":
      "contract Payload {\n" +
      "  revert Bad { payload: Bytes }\n" +
      "  write fn f() -> boolean ! Bad\n" +
      "}\n",
  });
  const built = ethvibe(dir, "build", "payload.eth");
  assert.equal(built.status, 0, built.stderr);
  const load = (name) =>
    import(pathToFileURL(path.join(dir, "dist", name)).href);
  const { Payload, Bad } = await load("payload.eth.js");
  const { EvmState } = await load("state.js");
  const { local } = await load("runtime.js");
  const { bytecode } = await load("bytecode.js");
  const owner = "0x" + "11".repeat(20),
    target = "0x" + "22".repeat(20),
    bytes = new Uint8Array([1, 2]);
  const state = new EvmState();
  state.deploy(target, Payload.abi, {
    f: (ctx) => ctx.revert("Bad", bytes),
  });
  const data = new Interface(Payload.abi).encodeErrorResult("Bad", [bytes]);
  // copy the 100-byte error from code offset 12, then revert
  const code = "0x6064600c60003960646000fd" + data.slice(2);
  const { provider } = await bytecode([{ address: target, code }]);
  for (const p of [local(state), provider]) {
    const result = await Effect.runPromise(
      Effect.result(Payload.connect(p, target, owner).f()),
    );
    assert.ok(Result.isFailure(result));
    assert.ok(result.failure instanceof Bad);
    assert.ok(result.failure.payload instanceof Uint8Array);
    assert.deepEqual([...result.failure.payload], [1, 2]);
  }
});

test("overloaded events are rejected on the second declaration", () => {
  const { diagnostics } = lower({
    fileName: "events.eth",
    source:
      "contract Q {\n  event E { a: Address }\n  event E { a: Uint256 }\n}",
  });
  assert.deepEqual(
    diagnostics.map(({ code, line }) => [code, line]),
    [["ET1003", 3]],
  );
});

test("block comments may share a declaration's boundary lines", () => {
  for (const source of [
    "signature f() /* first\nsecond */\n",
    "/* first\nsecond */ signature f()\n",
    "signature f() /* first\nmiddle\nlast */ signature g()\n",
  ]) {
    const { code, diagnostics } = lower({ fileName: "comment.abi", source });
    assert.deepEqual(diagnostics, []);
    assert.equal(code.split("\n").length, source.split("\n").length);
    const parsed = ts.transpileModule(code, {
      reportDiagnostics: true,
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    });
    assert.deepEqual(parsed.diagnostics, [], code);
    assert.match(parsed.outputText, /export const f =/);
  }
  const contract = lower({
    fileName: "comment.eth",
    source: "/* first\nsecond */ contract Q { view fn get() -> Wei }",
  });
  assert.deepEqual(contract.diagnostics, []);
  assert.ok(contract.code.startsWith("/* first\nsecond */ import "));
});

test("absolute and relative spellings name one source file", (t) => {
  const token = "signature transfer(to: Address, value: Uint256)\n";
  const dir = workspace(t, {
    "token.abi": token,
    "use.eth":
      'import { transfer } from "./token.abi.vibe"\n' +
      "export const selector = transfer\n",
    "other/token.abi": token,
  });
  const absolute = path.join(dir, "token.abi");
  for (const args of [
    [absolute, "use.eth"],
    ["use.eth", absolute],
  ]) {
    const r = ethvibe(dir, "check", ...args);
    assert.equal(r.status, 0, r.stderr);
  }
  const clash = ethvibe(dir, "lower", "token.abi", "other/token.abi");
  assert.equal(clash.status, 1);
  assert.match(clash.stderr, /Expected unique/);
});

test("the language guide states the supported Node version", () => {
  const { engines } = JSON.parse(fs.readFileSync("package.json", "utf8"));
  const guide = fs.readFileSync("docs/language.md", "utf8");
  assert.equal(">=" + guide.match(/Use a Node ([\d.]+)/)?.[1], engines.node);
});
