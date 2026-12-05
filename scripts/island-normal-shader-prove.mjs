// #1877: SSAOPass compiles MeshNormalMaterial. The trim must not blank those programs, and the production
// island chunk must still carry their source. Dev mode prebundles three.js on another path, so only a
// production build shows an empty string. Run after npm run build: npm run island-normal-shader-prove
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { DROP_CHUNK_KEYS } from "./trim-island-shaders.mjs";

const KEYS = ["meshnormal_vert", "meshnormal_frag"];

function readStringLiteral(code, i) {
  const q = code[i];
  if (q !== '"' && q !== "'" && q !== "`") return null;
  let out = "";
  for (let j = i + 1; j < code.length; j++) {
    const c = code[j];
    if (c === "\\") {
      const n = code[j + 1];
      out += n === "n" ? "\n" : n === "t" ? "\t" : n === "r" ? "\r" : n;
      j++;
      continue;
    }
    if (q === "`" && c === "$" && code[j + 1] === "{") throw new Error("shader string is interpolated");
    if (c === q) return { value: out, end: j + 1 };
    out += c;
  }
  throw new Error("unterminated shader string");
}

// The value of one ShaderChunk key in a built chunk. Empty string when the trim blanked it.
export function shaderProp(code, key) {
  const at = code.search(new RegExp(`(?:^|[\\{,])\\s*["']?${key}["']?\\s*:`));
  if (at < 0) return null;
  let i = code.indexOf(":", at) + 1;
  while (code[i] === " " || code[i] === "\n") i++;
  const literal = readStringLiteral(code, i);
  if (literal) return literal.value;
  const id = code.slice(i).match(/^[\w$]+/);
  if (!id) return null;
  const bound = code.search(new RegExp(`(?:const|let|var)\\s+${id[0]}\\s*=\\s*`));
  if (bound < 0) return null;
  const from = code.indexOf("=", bound) + 1;
  let k = from;
  while (code[k] === " ") k++;
  return readStringLiteral(code, k)?.value ?? null;
}

function assertKept(code, key, where) {
  const shader = shaderProp(code, key);
  assert.ok(shader, `${where} has no ${key} string`);
  assert.ok(shader.includes("#define NORMAL") && shader.includes("void main()"), `${where} ${key} is empty or not MeshNormalMaterial (${shader.length} chars)`);
  return shader;
}

assert.equal(shaderProp("meshnormal_vert:``", "meshnormal_vert"), "");
assert.equal(shaderProp('meshnormal_vert:""', "meshnormal_vert"), "");
assert.ok(assertKept('x,{meshnormal_vert:`#define NORMAL\nvoid main() { gl_Position = vec4(0.0); }`}', "meshnormal_vert", "fixture"));
for (const key of KEYS) {
  assert.equal(DROP_CHUNK_KEYS.includes(key), false, `trim list blanks ${key}; SSAOPass compiles MeshNormalMaterial`);
}

const files = readdirSync("dist/assets").filter((name) => /^IslandCanvas-[\w-]+\.js$/.test(name));
assert.equal(files.length, 1, "one built IslandCanvas chunk (run npm run build)");
const code = readFileSync(`dist/assets/${files[0]}`, "utf8");
for (const key of KEYS) {
  const shader = assertKept(code, key, files[0]);
  console.log(`ok  ${files[0]} ${key}: ${shader.length} chars, has void main()`);
}
console.log("island-normal-shader-prove ok");
