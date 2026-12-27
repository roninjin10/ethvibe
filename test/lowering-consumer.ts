import type { Lower } from "../src/lowering.js";
import {
  lower,
  compile,
  type LowerInput,
  type LowerDiagnostic,
  type LowerOutput,
} from "ethvibe/compiler";

const check: Lower = lower;
const input: LowerInput = { fileName: "a.eth", source: "const n = 1" };
const output: LowerOutput = lower(input);
const diagnostics: readonly LowerDiagnostic[] = output.diagnostics;
// @ts-expect-error the host must supply a file name
check({ source: "" });
const codes: string[] = output.diagnostics.map((item) => item.code);
const names: string[] = compile(input).blocks.map((block) => block.name);

// @ts-expect-error EthVibe still requires a diagnostic code
const missingCode: LowerDiagnostic = { line: 1, message: "invalid" };
output.diagnostics[0].message = "updated";
