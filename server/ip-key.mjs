// One key per client: ::ffff:a.b.c.d is a.b.c.d, and an IPv6 address is its /64 (first four hextets).
export function normIp(raw) {
  const a = String(raw).toLowerCase().replace(/^::ffff:/, "");
  if (!a.includes(":")) return a;
  const [head, tail = ""] = a.split("::");
  const h = head ? head.split(":") : [];
  const t = tail ? tail.split(":") : [];
  const full = a.includes("::") ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return full.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, "")).join(":");
}
// Direct clients are keyed on their socket address. Loopback is the tunnel (or local dev): there the address says nothing, so a
// cf-connecting-ip header is trusted (only a process on this machine can set it) and loopback without one is not metered.
export function ipKey(remote, header) {
  const r = String(remote ?? "127.0.0.1").toLowerCase().replace(/^::ffff:/, "");
  if (r !== "127.0.0.1" && r !== "::1") return normIp(r);
  return typeof header === "string" && header ? normIp(header.slice(0, 64)) : null;
}
