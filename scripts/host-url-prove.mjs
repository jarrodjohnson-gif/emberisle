// hostUrl (src/lib/net/host-url.ts) picks the WebSocket address of every online table:
// 1. ?host= wins over the page address, in dev and in a built page.
// 2. An empty ?host= falls back to the default address.
// 3. A built page dials the address it came from (ws or wss by protocol, port kept).
// 4. In dev the host is on port 8787 of the page's hostname.
// 5. An unrelated query changes nothing.
import assert from "node:assert/strict";
import { hostUrl } from "../src/lib/net/host-url.ts";

let checks = 0;
const eq = (a, b, msg) => {
  assert.equal(a, b, msg);
  checks++;
};
const loc = (protocol, host, search = "") => ({ protocol, hostname: host.split(":")[0], host, search });

eq(hostUrl(loc("https:", "a.com", "?host=wss://x"), true), "wss://x", "?host=wss://x wins with dev true");
eq(hostUrl(loc("https:", "a.com", "?host=wss://x"), false), "wss://x", "?host=wss://x wins with dev false");
eq(hostUrl(loc("http:", "a.com", "?host="), false), "ws://a.com", "empty ?host= falls back to the page address");
eq(hostUrl(loc("http:", "a.com", "?host="), true), "ws://a.com:8787", "empty ?host= falls back to the dev address");
eq(hostUrl(loc("https:", "a.com:8443"), false), "wss://a.com:8443", "https page gives wss and keeps the port");
eq(hostUrl(loc("http:", "a.com:8080"), false), "ws://a.com:8080", "http page gives ws and keeps the port");
eq(hostUrl(loc("http:", "localhost:8080"), true), "ws://localhost:8787", "dev on http gives ws on port 8787");
eq(hostUrl(loc("https:", "localhost:8080"), true), "wss://localhost:8787", "dev on https gives wss on port 8787");
eq(hostUrl(loc("https:", "a.com:8443", "?x=1"), false), "wss://a.com:8443", "an unrelated query changes nothing (built)");
eq(hostUrl(loc("http:", "localhost:8080", "?x=1"), true), "ws://localhost:8787", "an unrelated query changes nothing (dev)");

console.log(`host-url prove: ${checks} checks passed`);
