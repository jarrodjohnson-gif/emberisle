// #725: bot-feed-online-prove's hooks on the host it spawns (`node --import <this file> host.mjs`). Only host.mjs's own imports
// of rules.ts and ai.ts are wrapped; every other module gets the real ones.
//   - applyAction: each commit that raises seq is written to stderr as one `applied {...}` line, the host's applied order.
//     With FORCE_DICE=<a>,<b>, the FORCE_PATHS bot's next roll is rolled again until it shows those dice (rolls use
//     crypto, so a saved room cannot fix them).
//   - chooseBotAction: with FORCE_PATHS=<bot id>;<edge A>;<edge B> (an edge id has commas), that bot's next main phase lays
//     those paths in that order, then ends its turn. An ask and every other move stay the real bot's.
import { register } from "node:module";
import { isMainThread } from "node:worker_threads";

if (isMainThread) register(import.meta.url);

const WRAP = "?bot-feed-online-proof";
const RULES = new URL("../src/lib/game/rules.ts", import.meta.url).href;
const AI = new URL("../src/lib/game/ai.ts", import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  const out = await nextResolve(specifier, context);
  if (context.parentURL?.endsWith("/server/host.mjs") && (out.url === RULES || out.url === AI)) return { ...out, url: out.url + WRAP };
  return out;
}

export async function load(url, context, nextLoad) {
  if (url === RULES + WRAP) {
    return {
      format: "module",
      shortCircuit: true,
      source: `import * as real from ${JSON.stringify(RULES)};
export * from ${JSON.stringify(RULES)};
const [bot] = (process.env.FORCE_PATHS ?? "").split(";");
const dice = process.env.FORCE_DICE;
let rolled = !dice;
export function applyAction(state, actor, action, ...rest) {
  let r = real.applyAction(state, actor, action, ...rest);
  if (!rolled && action.type === "roll" && actor === bot && state.phase === "roll") {
    rolled = true;
    for (let i = 0; i < 100000 && !r.error && r.state.dice?.join(",") !== dice; i++) r = real.applyAction(state, actor, action, ...rest);
  }
  if (r && !r.error && r.state.seq > state.seq) {
    const { type, edgeId, vertexId, hexId } = action;
    process.stderr.write("applied " + JSON.stringify({ seq: r.state.seq, actor, type, edgeId, vertexId, hexId }) + "\\n");
  }
  return r;
}`,
    };
  }
  if (url === AI + WRAP) {
    return {
      format: "module",
      shortCircuit: true,
      source: `import * as real from ${JSON.stringify(AI)};
export * from ${JSON.stringify(AI)};
const [bot, ...edges] = (process.env.FORCE_PATHS ?? "").split(";").filter(Boolean);
let done = !bot;
export function chooseBotAction(g, pid, ...rest) {
  if (!done && pid === bot && g.phase === "main") {
    const next = edges.find((id) => g.edges.find((e) => e.id === id)?.path !== pid);
    if (next) return { type: "buildPath", edgeId: next };
    done = true;
    return { type: "endTurn" };
  }
  return real.chooseBotAction(g, pid, ...rest);
}`,
    };
  }
  return nextLoad(url, context);
}
