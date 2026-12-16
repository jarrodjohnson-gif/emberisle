// Proves savedSeat in src/lib/game/store.ts (#2334): a reload sits back down only for a well-formed saved seat on this host.
// Run: npm run saved-seat-prove
import assert from "node:assert/strict";
import { createServer } from "vite";

const store = new Map();
let throwOnGet = false;
globalThis.window = { location: { href: "https://isle.example/?x=1" }, matchMedia: () => ({ matches: false }), addEventListener() {}, removeEventListener() {} };
globalThis.document = { visibilityState: "visible", activeElement: null };
globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.localStorage = {
  getItem: (k) => {
    if (throwOnGet) throw new Error("storage denied");
    return store.has(k) ? store.get(k) : null;
  },
  setItem: (k, v) => { store.set(k, String(v)); },
  removeItem: (k) => { store.delete(k); },
};

const vite = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false },
  appType: "custom",
  logLevel: "error",
  plugins: [
    {
      name: "saved-seat-mocks",
      enforce: "pre",
      resolveId(source) {
        if (source === "@/lib/sound" || source.endsWith("/sound") || source.endsWith("/sound.ts")) return "\0mock-sound";
        if (source === "@/lib/net/table" || source.endsWith("/net/table") || source.endsWith("/net/table.ts")) return "\0mock-table";
        return null;
      },
      load(id) {
        if (id === "\0mock-sound") {
          return `export const haptics = {}; export const foregroundScope = 0;
            export function play() {} export function playLater() {} export function playTradePlease() {} export function stop() {}
            export function playForeground() {} export function cancelForeground() {} export function afterOutcome(t) { t(); }
            export function resetTradePlease() {} export function yourTurn() {}`;
        }
        if (id === "\0mock-table") return `export function hostUrl() { return "wss://isle.example/"; } export function connectTable() { return {}; }`;
        return null;
      },
    },
  ],
});

let checks = 0;
try {
  const { savedSeat } = await vite.ssrLoadModule("/src/lib/game/store.ts");
  const url = "https://isle.example/?x=1";
  const here = new URL(url).href;
  const KEY = "emberisle-seat";
  const put = (v) => store.set(KEY, typeof v === "string" ? v : JSON.stringify(v));
  const eq = (got, want, msg) => { assert.deepEqual(got, want, msg); checks++; };

  store.clear();
  eq(savedSeat(url), null, "1. nothing saved reads as none");
  put("not json");
  eq(savedSeat(url), null, "2. unparseable save reads as none, no throw");
  put({ code: "JJJ8", secret: "s" });
  eq(savedSeat(url), { code: "JJJ8", secret: "s" }, "3. a save with no host (older save) is returned");
  put({ code: "JJJ8", secret: "s", host: here });
  eq(savedSeat(url), { code: "JJJ8", secret: "s" }, "4a. a save for this host is returned, without the host field");
  put({ code: "JJJ8", secret: "s", host: "https://other.example/" });
  eq(savedSeat(url), null, "4b. a save for another host reads as none");
  put({ code: 7, secret: "s" });
  eq(savedSeat(url), null, "5a. a numeric code reads as none");
  put({ code: "JJJ8", secret: null });
  eq(savedSeat(url), null, "5b. a null secret reads as none");
  put(["JJJ8", "s"]);
  eq(savedSeat(url), null, "5c. a JSON array reads as none");
  put({ code: "JJJ8", secret: "s" });
  throwOnGet = true;
  eq(savedSeat(url), null, "6. getItem throwing (private mode) reads as none");
  throwOnGet = false;
} finally {
  await vite.close();
}
console.log(`saved-seat-prove: ${checks} checks passed`);
