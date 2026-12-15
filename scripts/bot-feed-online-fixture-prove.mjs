// #2265: bot-feed-online-prove's part 2 checks that the bot's two paths, laid A then B and B then A on a real host, end in
// the same board, hands, seq and log. That holds only for a pair whose order the rules cannot hear. When one path alone
// completes a longest path, "<bot> holds the longest path." lands after that path, so the two logs differ in order while
// both are right. This plays 300 games (seeded boards, the dice random as on the host) by the practice bot up to Ember's main phase, as part 1 does, takes the
// fixture part 2 would take (bot-feed-online-fixture.mjs), and checks by the rules alone that both orders end the same.
// Run: npm run bot-feed-online-fixture-prove
import { createGame } from "../src/lib/game/board.ts";
import { applyAction } from "../src/lib/game/rules.ts";
import { chooseBotAction } from "../src/lib/game/ai.ts";
import { history, playOrder, twoPathFixture } from "./bot-feed-online-fixture.mjs";

const GAMES = 300;
let failures = 0;
function check(ok, label, data) {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${data === undefined ? "" : " " + JSON.stringify(data)}`);
  if (!ok) failures++;
}

// A seeded game of Ember, Pine and one bot, every seat played by the practice bot, held at Ember's main phase once the bot
// has made two main-phase moves or by turn 14 (bot-feed-online-prove part 1's hold).
function toEmberMain(seed) {
  let g = createGame({ seed, humans: [{ name: "Ember" }, { name: "Pine" }], bots: 1 });
  const bot = g.players.find((p) => p.kind === "bot").id;
  const emberId = g.players.find((p) => p.name === "Ember").id;
  let botMain = 0;
  for (let i = 0; i < 3000 && g.phase !== "over"; i++) {
    if (g.phase === "main" && g.current === emberId && (botMain >= 2 || g.turn >= 14)) return { g, bot, emberId };
    const actor = g.phase === "discard" ? g.players.find((p) => (g.discardNeeded[p.id] ?? 0) > 0).id : g.current;
    const action = chooseBotAction(g, actor) ?? { type: "endTurn" };
    let r = applyAction(g, actor, action);
    if (r.error) r = applyAction(g, actor, { type: "endTurn" });
    if (r.error) return null;
    if (actor === bot && g.phase === "main" && action.type !== "endTurn") botMain++;
    g = r.state;
  }
  return null;
}

const differ = [];
let fixtures = 0;
let awards = 0;
for (let seed = 1; seed <= GAMES; seed++) {
  const start = toEmberMain(seed);
  if (!start) continue;
  const { g, bot, emberId } = start;
  const { ended, rolled, A, B } = twoPathFixture(structuredClone(g), bot, emberId);
  if (ended.error || ended.state.current !== bot || !rolled) continue;
  fixtures++;
  const [ab, ba] = [history(playOrder(rolled, bot, A, B)), history(playOrder(rolled, bot, B, A))];
  const held = (log) => log.filter((l) => / holds the longest path\.$/.test(l)).length;
  if (held(ab.log) > held(rolled.log)) awards++;
  const keys = Object.keys(ab).filter((k) => JSON.stringify(ab[k]) !== JSON.stringify(ba[k]));
  if (keys.length) {
    let i = 0;
    while (ab.log[i] === ba.log[i]) i++;
    differ.push({ seed, keys, AB: ab.log.slice(i, i + 4), BA: ba.log.slice(i, i + 4) });
  }
}
check(fixtures >= GAMES * 0.9, `control: ${fixtures} of ${GAMES} games reach a part-2 fixture`);
check(differ.length === 0, `every fixture's two orders end in the same board, hands, seq and log by the rules (${differ.length} of ${fixtures} fixtures differ; ${awards} with a longest-path award in the bot's turn)`, differ.slice(0, 3));
console.log(failures ? `bot-feed-online-fixture-prove: ${failures} FAILED` : "bot-feed-online-fixture-prove: all checks pass");
process.exit(failures ? 1 : 0);
