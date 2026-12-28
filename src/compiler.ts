import { id } from "ethers";
import ts from "typescript";
import type * as Lowering from "./lowering.js";

export type LowerInput = Lowering.LowerInput;

// EthVibe diagnostics always carry a code. Keep its writable output API.
type Mutable<T> = { -readonly [K in keyof T]: T[K] };
export interface LowerDiagnostic extends Mutable<Lowering.LowerDiagnostic> {
  code: string;
}
type Range = Mutable<Lowering.Span>;
export interface LowerOutput extends Lowering.LowerOutput {
  code: string;
  diagnostics: LowerDiagnostic[];
  segments: { source: Range; lowered: Range }[];
}
const solidity: Record<string, string> = {
  Address: "address",
  Bytes32: "bytes32",
  Hash: "bytes32",
  Selector: "bytes4",
  Bytes4: "bytes4",
  Bytes16: "bytes16",
  Hex: "bytes",
  Bytes: "bytes",
  Wei: "uint256",
  Gwei: "uint256",
  Uint256: "uint256",
  Uint8: "uint8",
  ChainId: "uint256",
  BlockNumber: "uint256",
  Slot: "uint256",
  BasisPoints: "uint16",
  boolean: "bool",
  string: "string",
};
const json = JSON.stringify;
const declarations = new Map([
  ["contract", "{"],
  ["protocol", "{"],
  ["signature", "("],
  ["topic", "("],
  ["fork", "="],
]);
const hexWidths: Record<string, number> = {
  Address: 40,
  Bytes32: 64,
  Hash: 64,
  Bytes4: 8,
  Bytes16: 32,
  Selector: 8,
  Hex: 0,
};
type Field = { name: string; type: string; indexed?: boolean };
type Fn = {
  name: string;
  inputs: Field[];
  output: string;
  errors: string[];
  view: boolean;
  line: number;
  sig: string;
};
type Block = {
  name: string;
  protocol: boolean;
  line: number;
  abi: object[];
  functions: Fn[];
  errors: Map<string, Field[]>;
  events: Record<string, string>;
  selectors: Record<string, string>;
  storage: Record<string, string>;
  layout: string[];
  uses: Field[];
};
const params = (fields: Field[]) =>
  fields.map((f) => f.name + ": " + f.type).join(", ");
const signature = (name: string, fields: Field[]) =>
  name + "(" + fields.map((f) => solidity[f.type]).join(",") + ")";
const abiFields = (fields: Field[]) =>
  fields.map((f) => ({ ...f, type: solidity[f.type] }));
function schema(type: string) {
  if (type === "boolean" || type === "string") return type;
  const guard =
    type === "Hash" ? "Bytes32" : type === "Selector" ? "Bytes4" : type;
  return (
    "Schema.declare<" +
    type +
    ">((x): x is " +
    type +
    " => " +
    guard +
    ".is(x))"
  );
}
function finish(b: Block) {
  const n = b.name;
  const methods = b.functions
    .map(
      (f) =>
        f.name +
        "(" +
        params(f.inputs) +
        "): " +
        f.output +
        "!" +
        (f.errors.length ? "(" + f.errors.join(" | ") + ")" : "never"),
    )
    .join("; ");
  const bind = b.functions.map((f) => {
    const factories = f.errors.map((e) => {
      const fields = b.errors.get(e) ?? [];
      return (
        e +
        ": (" +
        params(fields) +
        ") => new " +
        e +
        "({" +
        fields.map((x) => x.name).join(",") +
        "})"
      );
    });
    return (
      f.name +
      ": __ev.method(to, from, provider." +
      (f.view ? "eth_call" : "send") +
      ", " +
      n +
      "_" +
      f.name +
      ", " +
      n +
      "ABI, {" +
      factories.join(",") +
      "}, " +
      json(
        Object.fromEntries(
          f.errors.map((e) => [e, (b.errors.get(e) ?? []).map((x) => x.type)]),
        ),
      ) +
      ")"
    );
  });
  return (
    [
      "export const " + n + "ABI = " + json(b.abi) + " as const",
      "export service " + n + "Client { " + methods + " }",
      "export type " +
        n +
        "Revert = " +
        ([...b.errors.keys()].join(" | ") || "never"),
      "export const " +
        n +
        " = { abi: " +
        n +
        "ABI, functions: {" +
        b.functions.map((f) => f.name + ": " + n + "_" + f.name) +
        "}, topics: {" +
        Object.entries(b.events).map(
          ([k, v]) => k + ": Hash(Bytes32.unsafe(" + json(v) + "))",
        ) +
        "}, storage: {" +
        b.layout.join(",") +
        "}, connect(provider: __Provider.Shape, to: Address, from: Address): " +
        n +
        "Client.Shape {return {" +
        bind.join(",") +
        "}} }",
      ...(b.protocol
        ? [
            "export service " +
              n +
              "Protocol { readonly self: " +
              n +
              "Client.Shape; " +
              b.uses
                .map(
                  (f) => "readonly " + f.name + ": " + f.type + "Client.Shape",
                )
                .join("; ") +
              " }",
          ]
        : []),
    ].join("; ") + ";"
  );
}

// Token positions keep comments and strings out of the declaration grammar.
// Only an ambiguous slash or template interpolation needs the host parser.
// Ordinary declarations can be lowered with the scanner and a line index.
function lexicalSpans(source: string) {
  const sf = ts.createSourceFile("input.ts", source, ts.ScriptTarget.Latest);
  const spans = new Map<number, number>();
  function collect(node: ts.Node) {
    if (ts.isRegularExpressionLiteral(node) || ts.isTemplateExpression(node)) {
      spans.set(node.getStart(sf), node.end);
      return;
    }
    ts.forEachChild(node, collect);
  }
  collect(sf);
  return spans;
}

export function compile({ source, fileName }: LowerInput) {
  const lines = source.split("\n"),
    out = [...lines],
    diagnostics: LowerDiagnostic[] = [],
    segments: LowerOutput["segments"] = [];
  const blocks: Block[] = [];
  const fail = (line: number, code: string, message: string, column?: number) =>
    diagnostics.push({ line, code, message, column });
  const scan = ts.createScanner(
    ts.ScriptTarget.Latest,
    false,
    ts.LanguageVariant.Standard,
    source,
  );
  const tokens: {
    s: string;
    line: number;
    start: number;
    end: number;
    literal: string | undefined;
  }[] = [];
  const comments: { start: number; end: number }[] = [];
  const sf: ts.SourceFileLike = {
    text: source,
    getLineAndCharacterOfPosition(position) {
      return ts.getLineAndCharacterOfPosition(this, position);
    },
  };
  let lexical: Map<number, number> | undefined;
  for (
    let kind = scan.scan();
    kind !== ts.SyntaxKind.EndOfFileToken;
    kind = scan.scan()
  ) {
    const start = scan.getTokenPos();
    if (
      !lexical &&
      (kind === ts.SyntaxKind.SlashToken ||
        kind === ts.SyntaxKind.SlashEqualsToken ||
        kind === ts.SyntaxKind.TemplateHead)
    )
      lexical = lexicalSpans(source);
    const end = lexical?.get(start);
    if (end !== undefined) {
      scan.setTextPos(end);
      continue;
    }
    if (kind === ts.SyntaxKind.MultiLineCommentTrivia)
      comments.push({ start, end: scan.getTextPos() });
    if (
      kind >= ts.SyntaxKind.FirstTriviaToken &&
      kind <= ts.SyntaxKind.LastTriviaToken
    )
      continue;
    tokens.push({
      s: scan.getTokenText(),
      line: sf.getLineAndCharacterOfPosition(start).line + 1,
      start,
      end: scan.getTextPos(),
      literal:
        kind === ts.SyntaxKind.StringLiteral ||
        kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
          ? scan.getTokenValue()
          : undefined,
    });
  }
  for (let i = 0; i < tokens.length; i++) {
    const { s, line } = tokens[i];
    if (!Object.hasOwn(solidity, s) || tokens[i - 1]?.s === ".") continue;
    let j = i + 1;
    if (tokens[j]?.s === "." && tokens[j + 1]?.s === "unsafe") j += 2;
    if (tokens[j++]?.s !== "(") continue;
    const neg = tokens[j]?.s === "-";
    if (neg) j++;
    const arg = tokens[j];
    if (!arg || tokens[j + 1]?.s !== ")") continue;
    if (
      ["BasisPoints", "Uint8"].includes(s) &&
      /^(?:0[xob][\da-f_]+|[\d_]+)n?$/i.test(arg.s)
    ) {
      let v: bigint;
      try {
        v = BigInt(arg.s.replace(/_|n$/g, "")) * (neg ? -1n : 1n);
      } catch {
        fail(line, "ET1006", "Invalid integer literal");
        continue;
      }
      if (v < 0n || v > (s === "Uint8" ? 255n : 10000n))
        fail(line, "ET1006", s + " literal out of range");
    }
    if (arg.literal !== undefined && Object.hasOwn(hexWidths, s)) {
      const x = arg.literal,
        width = hexWidths[s];
      if (
        !/^0x(?:[a-fA-F0-9]{2})*$/.test(x) ||
        (width && x.length !== width + 2)
      )
        fail(line, "ET1003", "Malformed " + s + " literal");
    }
  }
  let pos = 0;
  const startLine = (i: number) => !i || tokens[i - 1].line < tokens[i].line;
  const at = () => tokens[pos]?.s;
  const take = () => tokens[pos++]?.s;
  function expect(s: string) {
    if (take() !== s) throw Error("Expected " + s);
  }
  function ident() {
    const name = take();
    if (
      !name ||
      !/^[$A-Z_a-z][$\w]*$/.test(name) ||
      ["__proto__", "constructor", "prototype"].includes(name)
    )
      throw Error("Expected safe identifier");
    return name;
  }
  function uniqueIdent(names: Set<string>, role: string) {
    const name = ident();
    if (names.has(name)) throw Error("Duplicate " + role + " " + name);
    names.add(name);
    return name;
  }
  function type() {
    const t = ident();
    if (!Object.hasOwn(solidity, t)) throw Error("Unknown ABI type " + t);
    return t;
  }
  function fields(end: string, event = false) {
    const list: Field[] = [];
    while (at() !== end) {
      const name = ident();
      expect(":");
      const indexed = event && at() === "indexed";
      if (indexed) take();
      if (list.some((x) => x.name === name))
        throw Error("Duplicate field " + name);
      if (indexed && list.filter((x) => x.indexed).length >= 3)
        throw Error("At most three indexed event fields");
      list.push({ name, type: type(), ...(event ? { indexed } : {}) });
      if (at() !== end && ![";", ","].includes(take()))
        throw Error("Expected field separator");
    }
    take();
    return list;
  }
  const touched = new Set<number>();
  function emit(line: number, text: string) {
    if (!touched.has(line)) {
      out[line - 1] = "";
      touched.add(line);
    }
    out[line - 1] += text + " ";
  }
  function startsDeclaration() {
    const { line, s } = tokens[pos];
    const marker = declarations.get(s);
    const next = tokens[pos + 1];
    if (!marker || next?.line !== line || !/^[$A-Za-z_]/.test(next.s))
      return false;
    // Keep ordinary expressions like `signature instanceof Object` intact.
    if (next.s === "in" || next.s === "instanceof") return false;
    if (next.s === "as" || next.s === "satisfies")
      return tokens[pos + 2]?.s === marker;
    return true;
  }
  const revertNames = new Set<string>();
  let depth = 0;
  while (pos < tokens.length) {
    const { line, s } = tokens[pos];
    if (depth || !startLine(pos) || !startsDeclaration()) {
      if (s === "{" || s === "${") depth++;
      if (s === "}") depth = Math.max(0, depth - 1);
      pos++;
      continue;
    }
    function finishLine() {
      const end = tokens[pos - 1].line;
      for (let i = line + 1; i <= end; i++) if (!touched.has(i)) emit(i, "");
      if (tokens[pos]?.line === end)
        throw Error("Start the next declaration on a new line");
    }
    try {
      take();
      const name = ident();
      if (s === "fork") {
        expect("=");
        const base = ident();
        emit(line, "export const " + name + " = " + base + ".fork();");
        if (at() === ";") take();
        finishLine();
        continue;
      }
      if (s === "signature" || s === "topic") {
        expect("(");
        const args = fields(")");
        const digest = id(signature(name, args));
        emit(
          line,
          "export const " +
            name +
            " = " +
            (s === "signature"
              ? "Selector(Bytes4.unsafe(" + json(digest.slice(0, 10)) + "))"
              : "Hash(Bytes32.unsafe(" + json(digest) + "))") +
            ";",
        );
        if (at() === ";") take();
        finishLine();
        continue;
      }
      if (fileName.endsWith(".abi"))
        throw Error("Use .eth for contract or protocol declarations");
      expect("{");
      const b: Block = {
        name,
        protocol: s === "protocol",
        line,
        abi: [],
        functions: [],
        errors: new Map(),
        events: {},
        selectors: {},
        storage: {},
        layout: [],
        uses: [],
      };
      blocks.push(b);
      const slots = new Set<string>(),
        selectors = new Set<string>(),
        dependencies = new Set(["self"]);
      emit(line, "");
      while (at() !== "}") {
        const l = tokens[pos]?.line ?? line;
        const tag = take();
        emit(l, "");
        if (tag === "uses" && b.protocol) {
          const dep = uniqueIdent(dependencies, "protocol dependency");
          expect(":");
          b.uses.push({ name: dep, type: ident() });
        } else if (tag === "storage") {
          const map = at() === "mapping";
          if (map) take();
          expect("slot");
          const index = BigInt(take());
          if (index < 0n || index >= 2n ** 256n) throw Error("Invalid slot");
          const slot = String(index);
          if (slots.has(slot))
            fail(l, "ET1001", "Duplicate storage slot " + slot);
          slots.add(slot);
          const field = ident();
          expect(":");
          let t = type();
          let expr = "Slot.unsafe(" + slot + "n)";
          if (map) {
            const keys: string[] = [];
            do {
              if (["string", "bytes"].includes(solidity[t]))
                throw Error("Mapping keys must be static");
              const k = "k" + keys.length;
              keys.push(k + ": " + t);
              expr =
                "__ev.mapping(" +
                expr +
                ", " +
                json(solidity[t]) +
                ", " +
                k +
                ")";
              expect("=>");
              t = type();
            } while (at() === "=>");
            expr = "(" + keys.join(", ") + ") => " + expr;
          }
          if (Object.hasOwn(b.storage, field))
            throw Error("Duplicate storage name " + field);
          b.storage[field] = slot;
          b.layout.push(field + ": " + expr);
        } else if (tag === "event" || tag === "revert") {
          const n =
            tag === "revert" ? uniqueIdent(revertNames, "revert") : ident();
          expect("{");
          const args = fields("}", tag === "event");
          b.abi.push({
            type: tag === "event" ? "event" : "error",
            name: n,
            inputs: abiFields(args),
            ...(tag === "event" ? { anonymous: false } : {}),
          });
          if (tag === "event") {
            if (Object.hasOwn(b.events, n))
              fail(l, "ET1003", "Overloaded event names unsupported");
            b.events[n] = id(signature(n, args));
          } else {
            b.errors.set(n, args);
            const decls = args
              .map((f) =>
                schema(f.type) === f.type
                  ? ""
                  : "const __" +
                    n +
                    "_" +
                    f.name +
                    " = " +
                    schema(f.type) +
                    "; ",
              )
              .join("");
            emit(
              l,
              decls +
                "export schema error " +
                n +
                " { " +
                args
                  .map(
                    (f) =>
                      f.name +
                      ": " +
                      (schema(f.type) === f.type
                        ? f.type
                        : "__" + n + "_" + f.name),
                  )
                  .join("; ") +
                " }",
            );
          }
        } else if (tag === "write" || tag === "view") {
          expect("fn");
          const n = ident();
          expect("(");
          const inputs = fields(")");
          expect("-");
          expect(">");
          const output = type(),
            errors = new Set<string>();
          if (at() === "!") {
            do {
              take();
              uniqueIdent(errors, "method revert");
            } while (at() === "|");
          }
          const sig = signature(n, inputs),
            sel = id(sig).slice(0, 10);
          if (selectors.has(sel))
            fail(l, "ET1002", "Selector collision " + sel);
          else if (Object.hasOwn(b.selectors, n))
            fail(l, "ET1003", "Overloaded names unsupported");
          selectors.add(sel);
          b.selectors[n] = sel;
          const view = tag === "view";
          b.functions.push({
            name: n,
            inputs,
            output,
            errors: [...errors],
            view,
            line: l,
            sig,
          });
          b.abi.push({
            type: "function",
            name: n,
            inputs: abiFields(inputs),
            outputs: [{ name: "", type: solidity[output] }],
            stateMutability: view ? "view" : "nonpayable",
          });
          emit(
            l,
            "export const " +
              name +
              "_" +
              n +
              " = __ev.codec<[" +
              inputs.map((f) => f.type) +
              "], " +
              output +
              ", " +
              json(sel) +
              ">(" +
              [
                json(sel),
                json(sig),
                json(inputs.map((f) => f.type)),
                json(solidity[output]),
                json(output),
              ].join(", ") +
              ");",
          );
          if (at() === "{" || at() === "emit" || at() === "storage") {
            if (
              view &&
              (at() === "{" || at() === "emit" || tokens[pos + 1]?.s === ".")
            )
              fail(l, "ET1004", "Views cannot write storage or emit events");
            if (at() === "{")
              throw Error("Function bodies belong in simulator handlers");
          }
        } else throw Error("Unexpected member " + tag);
        if (at() === ";") take();
        else if (tokens[pos] && at() !== "}" && !startLine(pos)) {
          take();
          throw Error("Expected a newline or semicolon between members");
        }
      }
      const end = tokens[pos].line;
      take();
      if (at() === ";") take();
      for (const f of b.functions)
        for (const e of f.errors)
          if (!b.errors.has(e))
            fail(f.line, "ET1005", "Undeclared revert " + e);
      finishLine();
      emit(end, finish(b));
    } catch (e) {
      const token = tokens[pos - 1];
      fail(
        token?.line ?? line,
        "ET1003",
        String(e),
        token && sf.getLineAndCharacterOfPosition(token.start).character + 1,
      );
      break;
    }
  }
  for (let i = 0; i < lines.length; i++)
    if (!touched.has(i + 1)) {
      const range = { line: i + 1, column: 1, length: lines[i].length };
      segments.push({ source: range, lowered: { ...range } });
    }
  if (blocks.length) {
    const first = blocks[0].line - 1;
    out[first] =
      'import * as __ev from "./state.js"; import type { EthProvider as __Provider } from "./runtime.vibe"; ' +
      out[first];
  }
  // A copied line may sit inside a comment that opens or closes on a generated
  // line. Restore those boundaries so the comment stays balanced.
  for (const { start, end } of comments) {
    const first = sf.getLineAndCharacterOfPosition(start).line;
    const parts = source.slice(start, end).split("\n");
    const last = first + parts.length - 1;
    if (!parts.some((_, i) => !touched.has(first + i + 1))) continue;
    if (touched.has(first + 1)) out[first] += parts[0];
    if (touched.has(last + 1)) out[last] = parts.at(-1) + " " + out[last];
  }
  return { code: out.join("\n"), diagnostics, segments, blocks };
}
export function lower(input: LowerInput): LowerOutput {
  const { code, diagnostics, segments } = compile(input);
  return { code, diagnostics, segments };
}
