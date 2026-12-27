#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { compile } from "../dist/compiler.js";
import ts from "typescript";

const root = path.resolve(import.meta.dirname, "..");
const read = (p) => fs.readFileSync(p, "utf8");
const config = JSON.parse(read(path.join(root, "tsconfig.json")));
const [cmd, ...files] = process.argv.slice(2);
function main() {
  if (cmd === "prompt") {
    process.stdout.write(read(path.join(root, "SKILL.md")));
    return;
  }
  if (!["lower", "selectors", "check", "build"].includes(cmd) || !files.length)
    throw Error(
      "Usage: ethvibe lower|selectors|check|build file.eth ... | prompt",
    );
  const units = new Map();
  const queue = new Set(files.map((f) => path.normalize(f)));
  const seen = new Set();
  for (const file of queue) {
    const resolved = path.resolve(file);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    const base = path.basename(file);
    if (!/\.(eth|abi)$/.test(base) || units.has(base))
      throw Error("Expected unique .eth or .abi file names");
    const o = compile({ fileName: file, source: read(file) });
    for (const d of o.diagnostics) {
      console.error(
        file +
          "(" +
          d.line +
          "," +
          (d.column ?? 1) +
          "): error " +
          d.code +
          ": " +
          d.message,
      );
      process.exitCode = 1;
    }
    units.set(base, { ...o, file });
    if (cmd === "build" || cmd === "check") {
      for (const { fileName } of ts.preProcessFile(o.code).importedFiles) {
        if (/^\.\/[^/]+\.(eth|abi)\.vibe$/.test(fileName)) {
          queue.add(path.join(path.dirname(file), fileName.slice(0, -5)));
        }
      }
    }
  }
  if (process.exitCode) return;
  if (cmd === "lower" || cmd === "selectors") {
    for (const u of units.values())
      console.log(
        cmd === "lower"
          ? u.code
          : JSON.stringify(
              u.blocks.map(({ name, selectors, events, storage }) => ({
                name,
                selectors,
                events,
                storage,
              })),
              null,
              2,
            ),
      );
    return;
  }
  const tmp = fs.mkdtempSync(path.resolve(".ethvibe-"));
  try {
    const src = path.join(tmp, "src");
    fs.mkdirSync(src);
    for (const f of ["state.ts", "runtime.vibe", "bytecode.ts"])
      fs.copyFileSync(path.join(root, "src", f), path.join(src, f));
    // 0.0.16 checks global declarations but omits their runtime imports.
    const globals = new Map();
    function register(file) {
      const name = path.basename(file),
        body = read(file);
      if (fs.existsSync(path.join(src, name)))
        throw Error("Duplicate source " + name);
      fs.writeFileSync(
        path.join(src, name),
        body.replace(/^export brand /gm, "export global brand "),
      );
      for (const [, brand] of body.matchAll(
        /^export (?:global )?brand (\w+)/gm,
      ))
        globals.set(brand, name);
    }
    for (const f of JSON.parse(read(path.join(root, "ethvibe.json"))).vibe
      .globalBrands)
      register(path.join(root, f));
    if (path.resolve() !== root && fs.existsSync("ethvibe.json"))
      for (const f of JSON.parse(read("ethvibe.json")).vibe.globalBrands)
        register(f);
    for (const [base, u] of units) {
      const tree = ts.createSourceFile(
        "unit.ts",
        u.code,
        ts.ScriptTarget.Latest,
      );
      const shadow = new Set();
      for (const stmt of tree.statements) {
        if (ts.isImportDeclaration(stmt)) {
          const c = stmt.importClause;
          shadow.add(c?.name?.text);
          for (const item of c?.namedBindings?.elements ?? [])
            shadow.add(item.name.text);
        }
        if (ts.isVariableStatement(stmt))
          for (const d of stmt.declarationList.declarations)
            shadow.add(d.name.text);
        if (stmt.name) shadow.add(stmt.name.text);
      }
      const imports = [];
      for (const [brand, name] of globals)
        if (
          !shadow.has(brand) &&
          new RegExp("\\b" + brand + "\\b").test(u.code)
        )
          imports.push("import { " + brand + ' } from "./' + name + '";');
      u.prefix = imports.join("");
      fs.writeFileSync(path.join(src, base + ".vibe"), u.prefix + u.code);
    }
    fs.writeFileSync(
      path.join(tmp, "package.json"),
      '{"type":"module","name":"ethvibe"}',
    );
    fs.writeFileSync(path.join(tmp, "tsconfig.json"), JSON.stringify(config));
    const bin =
      [root, process.cwd()]
        .map((r) => path.join(r, "node_modules/.bin/vibe"))
        .find((f) => fs.existsSync(f)) ?? "vibe";
    const result = spawnSync(
      bin,
      ["--pretty", "false", ...(cmd === "check" ? ["--noEmit"] : [])],
      { cwd: tmp, encoding: "utf8" },
    );
    if (result.error) throw result.error;
    let output = result.stdout + result.stderr;
    for (const [base, u] of units) {
      output = output.replaceAll("src/" + base + ".vibe(", u.file + "(");
      output = output.replace(/^(.*)\(1,(\d+)\):/gm, (raw, file, col) =>
        file === u.file
          ? file + "(1," + Math.max(1, Number(col) - u.prefix.length) + "):"
          : raw,
      );
    }
    if (output) process.stderr.write(output);
    if (result.status !== 0) {
      process.exitCode = 1;
      return;
    }
    if (cmd === "check") return;
    fs.mkdirSync("dist", { recursive: true });
    for (const dir of ["dist", ".vibe"]) {
      const from = path.join(tmp, dir);
      for (const f of fs.readdirSync(from)) {
        if (
          dir === ".vibe" ? !f.endsWith(".d.vibe.ts") : !/\.(js|d\.ts)$/.test(f)
        )
          continue;
        let body = read(path.join(from, f));
        if (f.endsWith(".ts"))
          body = body
            .replaceAll(src + "/", "ethvibe/src/")
            .replace(/((?:from |import\()"\.\/[^"]+)\.(?:vibe|ts)"/g, '$1.js"');
        fs.writeFileSync(path.join("dist", f), body);
      }
    }
    for (const [base, u] of units)
      for (const b of u.blocks) {
        const stem = u.blocks.length === 1 ? base : base + "." + b.name;
        fs.writeFileSync(
          "dist/" + stem + ".abi.json",
          JSON.stringify(b.abi, null, 2) + "\n",
        );
      }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
try {
  main();
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
