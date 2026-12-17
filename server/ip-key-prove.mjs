// Proves the per-address table-limit keys (#581, #2355): ipKey(remote, header) in server/ip-key.mjs.
// A direct client is keyed on its socket address, an IPv6 address is its /64, and on loopback the
// cf-connecting-ip header (cut to 64 characters) is trusted, with bare loopback not metered (null).
// Run: npm run ip-key-prove
import assert from "node:assert/strict";
import { ipKey } from "./ip-key.mjs";

assert.equal(ipKey("203.0.113.7", "198.51.100.1"), "203.0.113.7", "a direct client ignores the header");
assert.equal(ipKey("::ffff:203.0.113.7"), "203.0.113.7", "a mapped IPv4 address is the IPv4 address");

assert.equal(ipKey("2001:0DB8:0000:0001:aaaa:bbbb:cccc:dddd"), "2001:db8:0:1", "a full IPv6 address is its /64");
assert.equal(ipKey("2001:db8:0:1::5"), "2001:db8:0:1", "a compressed IPv6 address is its /64");
assert.equal(ipKey("2001:db8::"), "2001:db8:0:0", ":: expands to zero hextets");
assert.notEqual(ipKey("2001:db8:0:2::1"), ipKey("2001:db8::"), "a different /64 gets a different key");

for (const remote of ["127.0.0.1", "::1", "::ffff:127.0.0.1"]) {
  assert.equal(ipKey(remote, "198.51.100.1"), "198.51.100.1", `${remote} trusts the header`);
}
assert.equal(ipKey("127.0.0.1", "2001:db8:0:1::9"), "2001:db8:0:1", "a header IPv6 address is its /64");

assert.equal(ipKey("127.0.0.1"), null, "bare loopback is not metered");
assert.equal(ipKey("127.0.0.1", ""), null, "an empty header is not metered");
assert.equal(ipKey("127.0.0.1", ["x"]), null, "a non-string header is not metered");

const long = "a".repeat(200);
assert.equal(ipKey("127.0.0.1", long), ipKey("127.0.0.1", long.slice(0, 64)), "the header is cut to 64 characters");
assert.equal(ipKey("127.0.0.1", long).length, 64);

assert.equal(ipKey(undefined, "198.51.100.1"), "198.51.100.1", "an unknown remote counts as loopback");

console.log("ip-key-prove: ok");
