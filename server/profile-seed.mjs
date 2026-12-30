// Shared fixture helper for server profile proofs (#3451): writes profiles and remembered devices in the store's own
// schema while no host is running. Nobody signs in through this helper, so the scrypt verifier is only well formed.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PLAYER_COLORS } from "../src/lib/game/types.ts";

export function seedProfileStore(profilesDir, names, { deviceTtlMs = 24 * 60 * 60 * 1000, configure } = {}) {
  mkdirSync(profilesDir, { recursive: true });
  const doc = { schemaVersion: 1, profiles: {}, logins: {}, reservedLogins: {}, tombstones: {}, devices: {}, unknownLogins: {} };
  const out = {};
  for (const [i, name] of names.entries()) {
    const id = randomUUID();
    const login = `${name.toLowerCase()}-${randomBytes(3).toString("hex")}`;
    const now = Date.now();
    const extra = configure?.(name, i) ?? {};
    const deviceCount = extra.deviceCount ?? 1;
    doc.profiles[id] = {
      id,
      displayName: name,
      login,
      color: PLAYER_COLORS[1],
      backupColor: PLAYER_COLORS[0],
      catchphrase: extra.catchphrase ?? `${name} says hi`,
      winSongId: extra.winSongId ?? null,
      mediaKey: extra.mediaKey ?? null,
      createdAt: now,
      updatedAt: now,
      pin: { alg: "scrypt", N: 16384, r: 8, p: 1, salt: randomBytes(16).toString("base64"), hash: randomBytes(32).toString("base64") },
      guard: { times: [], pending: {}, lifetime: 0 },
    };
    doc.logins[login] = id;
    const tokens = [];
    for (let k = 0; k < deviceCount; k++) {
      const token = randomBytes(32).toString("base64url");
      doc.devices[createHash("sha256").update(token).digest("hex")] = { profileId: id, createdAt: now + k, expiresAt: now + deviceTtlMs };
      tokens.push(token);
    }
    out[name] = { id, login, token: tokens[0], tokens, catchphrase: doc.profiles[id].catchphrase };
  }
  writeFileSync(path.join(profilesDir, "profiles.json"), JSON.stringify(doc));
  return out;
}
