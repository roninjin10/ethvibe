#!/usr/bin/env bash
set -euo pipefail
export PATH="$PWD/node_modules/.bin:$PATH"
tmp=$(mktemp -d .ethvibe-probe-XXXXXXXX)
trap 'rm -rf "$tmp"' EXIT
cd "$tmp"
vibe --version
echo '{"compilerOptions":{"module":"NodeNext","target":"ES2023","types":[],"strict":true,"skipLibCheck":true,"rootDir":".","outDir":"out"},"include":["*.vibe"]}' > tsconfig.json
echo 'export global brand Account = string where (s) => s.length > 0' > account.vibe
echo 'export function valid(x: unknown): Account | undefined { if (x is Account) return x; return undefined }' > use.vibe
vibe --pretty false
echo "Global lookup succeeded. Emitted JS:"
cat out/use.js
node --input-type=module <<'JS'
import { valid } from "./out/use.js"
try {console.log(valid("ok"))}catch(error){console.log(error.name,error.message)}
JS
echo 'export brand Plain = string' > account.vibe
echo 'export const id = Plain("a")' > use.vibe
node --input-type=module <<'JS'
import fs from "node:fs"
const p=JSON.parse(fs.readFileSync("tsconfig.json"))
p.vibe={globalBrands:["./account.vibe"]}
fs.writeFileSync("option.json",JSON.stringify(p))
JS
if vibe -p option.json --noEmit --pretty false; then exit 1; fi
echo 'brand A = number where (n) => n > 0
brand B = string where (s) => s.length > 0
brand C = A & B' > use.vibe
echo "Mixed-base intersection:"
if vibe --noEmit --pretty false; then echo "Accepted by compiler"; fi
