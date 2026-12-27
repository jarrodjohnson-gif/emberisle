// #3048: chromium.launch({ paintBoard: false }) in proof-browser.mjs stops the 3D board's pixels, so only a proof that never
// looks at them may use it.
// - No scripts/*-prove.mjs with the paintBoard option reads pixels or draw counts. isle.renders is fine: the frames still run. One that starts to must drop the option.
//   One that saves pictures on request (SHOTS=1) paints the board for them.
//   { paintBoard: "switch" } is for a proof that looks at a few frames and paints those itself.
// - In a real browser, a WebGL clear and a WebGL draw reach the canvas by default and with paintBoard: true, and neither
//   does with paintBoard: false, through newContext and newPage alike. A 2D canvas still paints either way.
// Run: npm run paint-board-prove
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { chromium } from "./proof-browser.mjs";

const SELF = "paint-board-prove.mjs";
const PIXELS = /readPixels|getImageData|toDataURL|toBlob|pngjs|inflateSync|drawCalls|triangles|renderer\.info|(?:=|\(|return)\s*await [\w.]+\.screenshot\(|\.screenshot\(\s*\)|return [\w.]+\.screenshot\(|drawImage/;
// A switch that asks for pictures a person will look at. test-results/ pictures have none: they are debris, saved on every run.
const PICTURES = /process\.env\.\w*(?:SHOTS|PIC_DIR|CAPTURE)|"--save"|"--pictures"/;
const uncommented = (text) => text.replace(/^\s*\/\/.*$/gm, "");
const usesOption = (text) => /\bpaintBoard\s*:(?!\s*"switch")/.test(uncommented(text));
const blank = (files) => Object.keys(files).filter((f) => /\bpaintBoard\s*:\s*false\b/.test(uncommented(files[f])) && PICTURES.test(uncommented(files[f])));
const broken = (files) => Object.keys(files).filter((f) => usesOption(files[f]) && PIXELS.test(uncommented(files[f])));

const launch = "chromium.launch({ paintBoard: false });\n";
for (const [name, text, bad] of [
  ["reads WebGL pixels", `${launch}gl.readPixels(0, 0, 1, 1);`, true],
  ["reads canvas pixels", `${launch}pen.getImageData(0, 0, 1, 1);`, true],
  ["keeps a screenshot to look at", `${launch}const shot = await page.screenshot();`, true],
  ["takes a picture of one element", `${launch}const shot = (await page.locator("canvas").screenshot());`, true],
  ["returns a screenshot", `${launch}return page.screenshot({ scale: "css" });`, true],
  ["copies the board to a 2D canvas", `${launch}pen.drawImage(board, 0, 0);`, true],
  ["counts draw calls", `${launch}window.__isle.renderer.info.render`, true],
  ["waits for a frame", `${launch}window.__isle.renders > 0`, false],
  ["reads pixels and switches the paint itself", 'chromium.launch({ paintBoard: "switch" });\ngl.readPixels(0, 0, 1, 1);', false],
  ["reads pixels with the board painted", "chromium.launch();\ngl.readPixels(0, 0, 1, 1);", false],
  ["only saves a picture", `${launch}await page.screenshot({ path: "a.png" });`, false],
  ["names a pixel read in a comment", `${launch}// readPixels would need the board`, false],
]) {
  assert.equal(broken({ x: text }).length === 1, bad, `self-test: a proof that ${name}`);
  console.log(`ok   self-test: a proof that ${name} is ${bad ? "refused" : "allowed"}`);
}

assert.deepEqual(blank({ a: `${launch}const SHOTS = process.env.SHOTS;`, b: "chromium.launch({ paintBoard: !!process.env.SHOTS });", c: launch }), ["a"], "self-test: pictures on request");
console.log("ok   self-test: a proof that saves pictures on request but never paints is refused");
for (const wrong of ["docs/proofs/1", null]) await assert.rejects(chromium.launch({ paintBoard: wrong }), /paintBoard must be/, `launch refuses paintBoard: ${wrong}`);
console.log("ok   launch refuses a paintBoard that is not true, false or \"switch\"");

const files = Object.fromEntries(readdirSync("scripts").filter((f) => f.endsWith("-prove.mjs") && f !== SELF).map((f) => [f, readFileSync(`scripts/${f}`, "utf8")]));
const using = Object.keys(files).filter((f) => usesOption(files[f]));
assert.ok(using.length > 0, "some proof uses the option");
assert.deepEqual(broken(files), [], "these proofs look at pixels, so they need the board painted");
assert.deepEqual(blank(files), [], "these proofs save pictures on request, so they must paint the board then");
console.log(`ok   ${using.length} proofs skip the board's pixels and none of them reads any`);

function paint() {
  const gl = document.createElement("canvas").getContext("webgl2");
  const read = () => {
    const px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return [...px].join();
  };
  gl.clearColor(1, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  const cleared = read();
  const program = gl.createProgram();
  for (const [type, text] of [
    [gl.VERTEX_SHADER, "#version 300 es\nvoid main() { gl_Position = vec4(0, 0, 0, 1); gl_PointSize = 1000.0; }"],
    [gl.FRAGMENT_SHADER, "#version 300 es\nprecision mediump float; out vec4 c; void main() { c = vec4(0, 1, 0, 1); }"],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, text);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  gl.useProgram(program);
  gl.drawArrays(gl.POINTS, 0, 1);
  const pen = document.createElement("canvas").getContext("2d");
  pen.fillStyle = "#00f";
  pen.fillRect(0, 0, 1, 1);
  return { cleared, drawn: read(), flat: [...pen.getImageData(0, 0, 1, 1).data].join(), error: gl.getError() };
}

const RED = "255,0,0,255", GREEN = "0,255,0,255", BLUE = "0,0,255,255", NONE = "0,0,0,0";
for (const [name, options, want, turn] of [
  ["by default", undefined, [RED, GREEN]],
  ["paintBoard: true", { paintBoard: true }, [RED, GREEN]],
  ["paintBoard: false", { paintBoard: false }, [NONE, NONE]],
  ["paintBoard: switch, as it starts", { paintBoard: "switch" }, [RED, GREEN]],
  ["paintBoard: switch, turned off", { paintBoard: "switch" }, [NONE, NONE], false],
  ["paintBoard: false, turned on", { paintBoard: false }, [RED, GREEN], true],
]) {
  const browser = await chromium.launch(options);
  try {
    for (const [via, page] of [["newPage", await browser.newPage()], ["newContext", await (await browser.newContext()).newPage()]]) {
      // Init scripts run on a navigation, not on the blank page a tab starts with.
      await page.goto("data:text/html,<p>paint</p>");
      if (turn !== undefined) await page.evaluate((on) => { window.__paintBoard = on; }, turn);
      assert.deepEqual(await page.evaluate(paint), { cleared: want[0], drawn: want[1], flat: BLUE, error: 0 }, `${name}, ${via}`);
      console.log(`ok   ${name}, ${via}: cleared ${want[0]}, drawn ${want[1]}, a 2D canvas still paints`);
    }
  } finally {
    await browser.close();
  }
}
console.log("paint-board-prove: all passed");
