// Proves appendLog / GAME_LOG_MAX in src/lib/game/store.ts (the game-log line cap):
// 1. No lines returns the very same array.
// 2. Lines are stamped with one shared numeric `at`, in order, with their text.
// 3. The log keeps the newest GAME_LOG_MAX (200) lines.
// 4. The input array is never mutated.
// Runs in Node through Vite's SSR loader, no browser. Run: npm run append-log-prove
import assert from "node:assert/strict";
import { createServer } from "vite";

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
  };
}
globalThis.window = {
  location: { href: "https://emberisle.example/" },
  matchMedia: () => ({ matches: false }),
  addEventListener() {},
  removeEventListener() {},
};
globalThis.document = { visibilityState: "visible", activeElement: null };
globalThis.localStorage = makeStorage();
globalThis.sessionStorage = makeStorage();

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
  plugins: [
    {
      name: "append-log-mocks",
      enforce: "pre",
      resolveId(source) {
        if (source === "@/lib/sound" || source.endsWith("/sound") || source.endsWith("/sound.ts")) return "\0mock-sound";
        if (source === "@/lib/net/table" || source.endsWith("/net/table") || source.endsWith("/net/table.ts")) return "\0mock-table";
        return null;
      },
      load(id) {
        if (id === "\0mock-sound") {
          return `
            export const haptics = {};
            export function play() {}
            export function playLater() {}
            export function playTradePlease() {}
            export function stop() {}
            export function playForeground() {}
            export function cancelForeground() {}
            export function afterOutcome(then) { then(); }
            export const foregroundScope = 0;
            export function resetTradePlease() {}
            export function yourTurn() {}
          `;
        }
        if (id === "\0mock-table") {
          return `
            export function hostUrl() { return "wss://emberisle.example/"; }
            export function connectTable() { return new Proxy({}, { get: () => () => true }); }
          `;
        }
        return null;
      },
    },
  ],
});

try {
  const { appendLog, GAME_LOG_MAX } = await vite.ssrLoadModule("/src/lib/game/store.ts");
  assert.equal(GAME_LOG_MAX, 200, "GAME_LOG_MAX is 200");
  const old = (n, tag = "old") => Array.from({ length: n }, (_, i) => ({ at: 1, text: `${tag}${i}` }));
  const texts = (n, tag) => Array.from({ length: n }, (_, i) => `${tag}${i}`);
  const frozenCopy = (log) => JSON.stringify(log);

  // 1. No lines: the same array.
  const same = old(5);
  assert.equal(appendLog(same, []), same, "case 1: empty lines returns the same array");
  const emptyLog = [];
  assert.equal(appendLog(emptyLog, []), emptyLog, "case 1: empty log and no lines returns the same array");

  // 2. Two lines on an empty log: in order, one shared numeric `at`.
  const empty = [];
  const two = appendLog(empty, ["a", "b"]);
  assert.equal(two.length, 2, "case 2: two entries");
  assert.deepEqual(two.map((l) => l.text), ["a", "b"], "case 2: order and text");
  assert.equal(typeof two[0].at, "number", "case 2: at is a number");
  assert.equal(two[0].at, two[1].at, "case 2: both lines share one at");
  assert.equal(empty.length, 0, "case 5: empty input not mutated");

  // 3. 199 + 3: length 200, first old line dropped, new three last in order.
  const l199 = old(199);
  const before3 = frozenCopy(l199);
  const r3 = appendLog(l199, texts(3, "new"));
  assert.equal(r3.length, 200, "case 3: length 200");
  assert.equal(r3[0].text, "old2", "case 3: oldest two lines dropped (199 + 3 - 200)");
  assert.ok(!r3.some((l) => l.text === "old0" || l.text === "old1"), "case 3: old0 and old1 gone");
  assert.deepEqual(r3.slice(-3).map((l) => l.text), ["new0", "new1", "new2"], "case 3: new lines last, in order");
  assert.equal(frozenCopy(l199), before3, "case 5: 199-line input not mutated");
  assert.equal(l199.length, 199, "case 5: 199-line input length unchanged");

  // 4. 200 + 250: exactly the last 200 of the new lines.
  const l200 = old(200);
  const before4 = frozenCopy(l200);
  const news = texts(250, "new");
  const r4 = appendLog(l200, news);
  assert.equal(r4.length, 200, "case 4: length 200");
  assert.deepEqual(r4.map((l) => l.text), news.slice(-200), "case 4: exactly the last 200 new lines");
  assert.equal(frozenCopy(l200), before4, "case 5: 200-line input not mutated");
  assert.equal(l200.length, 200, "case 5: 200-line input length unchanged");

  console.log("append-log-prove: ok");
} finally {
  await vite.close();
}
