// #814: the gameplay background music (docs/design/sound.md, "Game music"). Headless Chromium on the practice table, with real
// audio elements (every `new Audio` is recorded so the proof can read the track's paused, volume, loop and currentTime).
// - nothing is requested or played before the first press or key, even on the play screen;
// - after it the track plays at 0.12, loops (seek to the end, it wraps and keeps playing) and the lobby counts as a play screen;
// - game_start ducks it to 30% (0.036) and its end, and a cut-off sting, restore 0.12;
// - mute stops it and unmuting resumes it, the same for a watcher; the Music toggle stops and resumes it and is remembered;
// - the win screen stops it (a rematch brings it back). Returning to the title keeps the same track playing (#1279).
// - on a fresh title, one tap starts it; the lobby keeps that same element; Music off never creates it; the title's
//   sound button mutes it and unmuting resumes it.
// - one fresh run goes title, lobby, then the practice start: the same element fires play once, never pause, and
//   does not rewind across that start, the game_start sting, and the first roll (#1279).
// - a hidden page pauses the track and the long clips and a visible one lets them go on; short sounds play on; a pause from
//   outside, or a refused return, is undone by the return or the next press (#3114). The page's visibility is faked and
//   the outside pause is a pause() call: a real phone's own rules are not tested here.
// Zero console errors. Run: npm run music-prove
import assert from "node:assert/strict";
import { chromium } from "./proof-browser.mjs";
import { createServer } from "vite";

const PORT = Number(process.env.VITE_PORT) || 8121;
const vite = await createServer({ server: { host: "127.0.0.1", port: PORT, strictPort: true }, logLevel: "error" });
await vite.listen();
const browser = await chromium.launch({
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const errors = [];
const requests = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (what) => console.log(`ok ${what}`);
const TRACK = "old_tower_inn_loop.mp3";

async function until(check, what, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const got = await check();
    if (got) return got;
    await sleep(50);
  }
  throw new Error(`timed out: ${what}`);
}

let code = 0;
try {
  const page = await (await browser.newContext({ viewport: { width: 640, height: 400 } })).newPage();
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => requests.push(new URL(r.url()).pathname));
  await page.addInitScript(() => {
    window.__audios = [];
    const Real = window.Audio;
    window.Audio = function (src) {
      const a = new Real(src);
      a.__pauses = 0;
      a.addEventListener("pause", () => a.__pauses++);
      window.__audios.push(a);
      return a;
    };
  });
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.waitForFunction(() => window.__emberisle);
  // The track as the page sees it, or null before the page has asked for it.
  const track = () =>
    page.evaluate((f) => {
      const a = window.__audios.find((x) => x.src.endsWith(f));
      return a && { paused: a.paused, volume: a.volume, loop: a.loop, t: a.currentTime, d: a.duration, ended: a.ended, pauses: a.__pauses, id: window.__audios.indexOf(a) };
    }, TRACK);
  const sound = (fn, arg) => page.evaluate(async ([f, a]) => { const m = await import("/src/lib/sound.ts"); return new Function("m", "a", `return (${f})(m, a)`)(m, a); }, [fn.toString(), arg]);
  const set = (patch) => page.evaluate((p) => window.__emberisle.setState(p), patch);
  const playing = async () => { const t = await track(); return !!t && !t.paused; };

  // ---- Before the first interaction: the play screen, and still nothing asked for or played.
  await page.evaluate(() => window.__emberisle.getState().startAi());
  await page.waitForFunction(() => window.__emberisle.getState().screen === "play");
  await sleep(1200);
  assert.equal(await track(), undefined, "no track element before the first interaction");
  assert.ok(!requests.some((r) => r.endsWith(TRACK)), "the track is not fetched before the first interaction");
  ok("nothing is requested or played before the first interaction, on the play screen");

  // ---- After it: plays quietly and loops.
  await page.keyboard.press("Shift");
  await until(playing, "the track plays after the first key");
  let t = await track();
  assert.equal(t.volume, 0.12, "volume 0.12");
  assert.equal(t.loop, true, "loop on");
  const t0 = (await track()).t;
  await until(async () => (await track()).t > t0 + 0.3, "currentTime advances");
  ok(`the track plays at ${t.volume}, loop=${t.loop}, and its clock advances`);
  t = await until(async () => { const x = await track(); return x.d > 10 && x; }, "the loop file decoded to its full length");
  await page.evaluate(([f, d]) => { const a = window.__audios.find((x) => x.src.endsWith(f)); a.currentTime = d - 0.6; }, [TRACK, t.d]);
  await until(async () => { const x = await track(); return x.t < 3 && !x.paused && !x.ended; }, "the track wraps to the start and keeps playing");
  ok("it loops: seeking to the last 0.6 s wraps to the start, still playing");

  // ---- Ducking under the game's own stings.
  await sound((m) => m.play("game_start", 0.5));
  await until(async () => (await track()).volume < 0.1, "ducked while game_start plays");
  t = await track();
  assert.ok(Math.abs(t.volume - 0.036) < 1e-9, `ducked to 30% (0.036), got ${t.volume}`);
  assert.ok(!t.paused, "still playing while ducked");
  ok(`game_start ducks it to ${t.volume}`);
  await until(async () => (await track()).volume === 0.12, "restored after game_start ends", 30_000);
  ok("the volume is back to 0.12 when game_start ends");
  // Wait for the game_start clip itself to be over (it was a fixed 300 ms settle), then start the next sting.
  await page.waitForFunction(
    () => window.__audios.filter((a) => a.src.includes("game_start")).every((a) => a.paused || a.ended),
    undefined,
    { timeout: 10_000 },
  );
  await sound((m) => m.play("game_lose", 0.5));
  await until(async () => (await track()).volume < 0.1, "ducked while game_lose plays");
  await sound((m) => m.stop("game_lose"));
  await until(async () => (await track()).volume === 0.12, "restored when the sting is cut off");
  ok("a cut-off sting restores it too");

  // #1284: changing the background bed never changes the stings' own default gains.
  for (const name of ["game_start", "match_point", "game_lose", "end_music"]) {
    await sound((m, name) => m.play(name), name);
    await until(() => page.evaluate((name) => window.__audios.some((a) => a.src.includes(name) && !a.paused), name), `${name} starts`);
    assert.equal(await page.evaluate((name) => window.__audios.find((a) => a.src.includes(name)).volume, name), 1, `${name} keeps its default gain`);
    assert.ok(Math.abs((await track()).volume - 0.036) < 1e-9, `${name} ducks the background to 0.036`);
    await sound((m, name) => m.stop(name), name);
    await until(async () => (await track()).volume === 0.12, `${name} restores the background`);
  }
  ok("all four stings keep gain 1 and duck only the background bed");

  // ---- Mute, and the Music toggle.
  await sound((m) => m.setMuted(true));
  assert.equal(await playing(), false, "muted: stopped");
  await sleep(300);
  await sound((m) => m.setMuted(false));
  await until(playing, "unmuting resumes it");
  ok("mute stops it, unmuting resumes it");
  await set({ spectator: true });
  await sound((m) => m.setMuted(true));
  assert.equal(await playing(), false, "a muted watcher hears no music");
  await sound((m) => m.setMuted(false));
  await until(playing, "the watcher's unmute resumes it");
  await set({ spectator: false });
  ok("a watcher follows the same mute rule");
  await sound((m) => m.setMusicOn(false));
  assert.equal(await playing(), false, "Music off: stopped");
  assert.equal(await page.evaluate(() => localStorage.getItem("emberisle-music")), "0", "the choice is remembered");
  await sound((m) => m.setMusicOn(true));
  await until(playing, "Music on resumes it");
  ok("the Music toggle stops and resumes it, and is stored");

  // ---- The Sound panel's Music and ambience mute drives the same switch.
  await page.getByRole("button", { name: "Table menu" }).first().click();
  await page.getByTestId("sound-entry").click({ timeout: 5000 });
  const row = page.getByTestId("sound-mute-music");
  await row.waitFor({ timeout: 5000 });
  await row.click();
  assert.equal(await playing(), false, "the panel's mute switches it off");
  await row.click();
  await until(playing, "the panel's mute switches it on");
  ok("the Sound panel's Music and ambience mute switches it off and on");

  // ---- The lobby counts, the win screen stops it, a rematch resumes it, the title keeps the same track (#1279).
  await set({ screen: "lobby" });
  await sleep(300);
  assert.equal(await playing(), true, "plays in the lobby");
  assert.equal((await track()).volume, 0.12, "lobby background volume 0.12");
  const lobbyTrack = await track();
  await set({ screen: "play" });
  await until(async () => (await track()).t > lobbyTrack.t + 0.1, "clock advances across lobby to game");
  const gameTrack = await track();
  assert.equal(gameTrack.volume, 0.12, "game background volume 0.12");
  assert.equal(gameTrack.id, lobbyTrack.id, "lobby and game keep one track element");
  assert.equal(gameTrack.pauses, lobbyTrack.pauses, "lobby to game never pauses the track");
  assert.equal(await page.evaluate((f) => window.__audios.filter((a) => a.src.endsWith(f)).length, TRACK), 1, "one background element across lobby and game");
  ok("lobby and game keep volume 0.12 on one advancing, uninterrupted track");
  const phase = await page.evaluate(() => window.__emberisle.getState().state.phase);
  await page.evaluate(() => { const s = window.__emberisle.getState().state; window.__phase = s.phase; window.__emberisle.setState({ state: { ...s, phase: "over", winner: s.players[0].id } }); });
  await until(async () => !(await playing()), "stopped at the win screen");
  ok("it stops at the win screen");
  await page.evaluate((p) => { const s = window.__emberisle.getState().state; window.__emberisle.setState({ state: { ...s, phase: p, winner: null } }); }, phase);
  await until(playing, "a rematch brings it back");
  ok("it comes back when the game leaves the win screen");
  await page.evaluate((f) => {
    const a = window.__audios.find((x) => x.src.endsWith(f));
    a.currentTime = 20;
    a.dataset.ember = "held";
  }, TRACK);
  await page.evaluate(() => window.__emberisle.getState().goTitle());
  await sleep(400);
  const onTitle = await track();
  assert.equal(onTitle.paused, false, "still playing on the title");
  assert.ok(onTitle.t > 15, `the title did not rewind it (t=${onTitle.t})`);
  assert.equal(await page.evaluate((f) => window.__audios.find((x) => x.src.endsWith(f)).dataset.ember, TRACK), "held", "the same element is still the one that was playing");
  ok("returning to the title keeps the same track playing");
  await page.evaluate(() => window.__emberisle.getState().startAi());
  await until(playing, "a new game from the title keeps it playing");
  assert.equal(await page.evaluate((f) => window.__audios.filter((x) => x.src.endsWith(f)).length, TRACK), 1, "one track element after a title and game round trip");
  ok("a title and game round trip reuses the one track element");

  // ---- A fresh title: nothing until one tap, then the lobby continues that same play. Mute, and Music off.
  const stub = () => {
    window.__audios = [];
    const Real = window.Audio;
    window.Audio = function (src) {
      const a = new Real(src);
      window.__audios.push(a);
      return a;
    };
  };
  const titlePage = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  const titleReqs = [];
  titlePage.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  titlePage.on("pageerror", (e) => errors.push(String(e)));
  titlePage.on("request", (r) => titleReqs.push(new URL(r.url()).pathname));
  await titlePage.addInitScript(stub);
  await titlePage.goto(`http://127.0.0.1:${PORT}/`);
  await titlePage.waitForFunction(() => window.__emberisle);
  await titlePage.getByTestId("title-card").waitFor();
  await sleep(800);
  const titleTrack = () => titlePage.evaluate((f) => {
    const a = window.__audios.find((x) => x.src.endsWith(f));
    return a && { paused: a.paused, t: a.currentTime };
  }, TRACK);
  assert.equal(await titleTrack(), undefined, "no track element on the title before a tap");
  assert.ok(!titleReqs.some((r) => r.endsWith(TRACK)), "the track is not fetched on the title before a tap");
  await titlePage.mouse.click(8, 8);
  await until(async () => { const x = await titleTrack(); return !!x && !x.paused; }, "the track plays on the title after one tap");
  await until(async () => (await titleTrack()).t > 0.2, "the title clock advances");
  const atTitle = (await titleTrack()).t;
  await titlePage.getByTestId("sound-toggle").click();
  await until(async () => (await titleTrack()).paused, "the title sound button mutes it");
  await titlePage.getByTestId("sound-toggle").click();
  await until(async () => { const x = await titleTrack(); return !!x && !x.paused; }, "the title sound button resumes it");
  await titlePage.evaluate(() => window.__emberisle.setState({ screen: "lobby" }));
  await sleep(400);
  const inLobby = await titleTrack();
  assert.equal(inLobby.paused, false, "still playing in the lobby");
  assert.ok(inLobby.t + 0.05 >= atTitle, `the lobby did not restart it (title ${atTitle}, lobby ${inLobby.t})`);
  assert.equal(await titlePage.evaluate((f) => window.__audios.filter((x) => x.src.endsWith(f)).length, TRACK), 1, "one track element from the title into the lobby");
  ok("one tap on the title starts the track; mute works; the lobby keeps that play");

  // ---- Title, lobby, then the practice start: one play, no pause, no rewind, through the sting and the first roll.
  const contPage = await (await browser.newContext({ viewport: { width: 1280, height: 720 } })).newPage();
  contPage.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  contPage.on("pageerror", (e) => errors.push(String(e)));
  await contPage.addInitScript(() => {
    window.__audios = [];
    const Real = window.Audio;
    window.Audio = function (src) {
      const a = new Real(src);
      a.__plays = 0;
      a.__pauses = 0;
      a.__last = 0;
      a.__rewound = false;
      a.addEventListener("play", () => { a.__plays += 1; });
      a.addEventListener("pause", () => { a.__pauses += 1; });
      const note = () => {
        if (a.currentTime + 0.15 < a.__last) a.__rewound = true;
        if (a.currentTime > a.__last) a.__last = a.currentTime;
      };
      a.addEventListener("timeupdate", note);
      a.addEventListener("seeked", note);
      window.__audios.push(a);
      return a;
    };
  });
  await contPage.goto(`http://127.0.0.1:${PORT}/`);
  await contPage.waitForFunction(() => window.__emberisle);
  await contPage.getByTestId("title-card").waitFor();
  const contTrack = () => contPage.evaluate((f) => {
    const a = window.__audios.find((x) => x.src.endsWith(f));
    return a && { paused: a.paused, t: a.currentTime, plays: a.__plays, pauses: a.__pauses, rewound: a.__rewound, volume: a.volume };
  }, TRACK);
  await contPage.mouse.click(8, 8);
  await until(async () => { const x = await contTrack(); return !!x && !x.paused && x.plays === 1; }, "one play starts the track on the title");
  await contPage.evaluate((f) => { window.__audios.find((x) => x.src.endsWith(f)).dataset.ember = "held"; }, TRACK);
  const atContTitle = await contTrack();
  await contPage.evaluate(() => window.__emberisle.setState({ screen: "lobby" }));
  await sleep(400);
  const atContLobby = await contTrack();
  assert.equal(atContLobby.paused, false, "still playing in the lobby before Start");
  assert.equal(atContLobby.plays, 1, "the lobby does not start the track again");
  assert.equal(atContLobby.pauses, 0, "the lobby does not pause the track");
  assert.equal(atContLobby.rewound, false, "the lobby does not rewind the track");
  assert.ok(atContLobby.t + 0.05 >= atContTitle.t, `lobby time went back (title ${atContTitle.t}, lobby ${atContLobby.t})`);
  await contPage.evaluate(() => window.__emberisle.getState().startAi());
  await until(async () => {
    const sting = await contPage.evaluate(() => {
      const a = window.__audios.find((x) => x.src.endsWith("game_start.mp3"));
      return !!a && !a.paused && !a.ended;
    });
    const x = await contTrack();
    return sting && x && !x.paused && x.volume < 0.1;
  }, "game_start ducks the track after Start");
  const duringSting = await contTrack();
  assert.equal(duringSting.plays, 1, "the sting does not play the track a second time");
  assert.equal(duringSting.pauses, 0, "the sting does not pause the track");
  assert.equal(duringSting.rewound, false, "the sting does not rewind the track");
  const started = await contPage.evaluate(async () => {
    const ai = await import("/src/lib/game/ai.ts");
    for (let i = 0; i < 40; i++) {
      const st = window.__emberisle.getState().state;
      if (!st) throw new Error("no game");
      if (st.phase === "roll") {
        const rolled = window.__emberisle.getState().dispatch({ type: "roll" }, st.current, true);
        if (!rolled.ok) throw new Error(rolled.error || "roll failed");
        const after = window.__emberisle.getState().state;
        return { rolls: after.rolls, phase: after.phase, screen: window.__emberisle.getState().screen };
      }
      const actor = st.current;
      const action = ai.chooseBotAction(st, actor);
      if (!action) throw new Error(`stuck in ${st.phase} for ${actor}`);
      const result = window.__emberisle.getState().dispatch(action, actor, true);
      if (!result.ok) throw new Error(result.error || `could not ${action.type}`);
    }
    throw new Error("never reached the first roll");
  });
  assert.equal(started.screen, "play", "Start left the lobby for the table");
  assert.ok(started.rolls >= 1, "the first roll happened");
  const afterStart = await contTrack();
  assert.equal(afterStart.plays, 1, "Start does not play the track a second time");
  assert.equal(afterStart.pauses, 0, "Start, the sting and the first roll never pause the track");
  assert.equal(afterStart.rewound, false, "Start does not rewind the track");
  assert.ok(afterStart.t + 0.05 >= atContLobby.t, `time went back at Start (lobby ${atContLobby.t}, play ${afterStart.t})`);
  assert.equal(await contPage.evaluate((f) => window.__audios.filter((x) => x.src.endsWith(f)).length, TRACK), 1, "one track element from the title through the first roll");
  assert.equal(await contPage.evaluate((f) => window.__audios.find((x) => x.src.endsWith(f)).dataset.ember, TRACK), "held", "the same element is still the one from the title");
  ok("title to lobby to Start keeps one play through the sting and the first roll");

  const offContext = await browser.newContext();
  const offPage = await offContext.newPage();
  const offReqs = [];
  offPage.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  offPage.on("pageerror", (e) => errors.push(String(e)));
  offPage.on("request", (r) => offReqs.push(new URL(r.url()).pathname));
  await offPage.addInitScript(() => {
    localStorage.setItem("emberisle-music", "0");
    window.__audios = [];
    const Real = window.Audio;
    window.Audio = function (src) {
      const a = new Real(src);
      window.__audios.push(a);
      return a;
    };
  });
  await offPage.goto(`http://127.0.0.1:${PORT}/`);
  await offPage.waitForFunction(() => window.__emberisle);
  await offPage.getByTestId("title-card").waitFor();
  await offPage.mouse.click(8, 8);
  await sleep(800);
  assert.equal(await offPage.evaluate((f) => window.__audios.some((x) => x.src.endsWith(f))), false, "Music off: no track element after a tap");
  assert.equal(await offPage.evaluate((f) => window.__audios.some((x) => x.src.endsWith(f)), TRACK), false, "Music off: the named track element is absent after a tap");
  assert.ok(!offReqs.some((r) => r.endsWith(TRACK)), "Music off: the track is never fetched");
  ok("with the saved music setting off, a tap on the title never starts it");

  // ---- #3114: leaving the app and coming back. Every case runs, then any failure fails the proof, so one run lists them all.
  for (const c of browser.contexts()) await c.close(); // their boards would keep drawing and slow every wait here
  const awayPage = await (await browser.newContext({ viewport: { width: 640, height: 400 } })).newPage();
  awayPage.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  awayPage.on("pageerror", (e) => errors.push(String(e)));
  await awayPage.addInitScript(() => {
    window.__hidden = false;
    Object.defineProperty(document, "hidden", { get: () => window.__hidden });
    Object.defineProperty(document, "visibilityState", { get: () => (window.__hidden ? "hidden" : "visible") });
    window.__show = (visible) => { window.__hidden = !visible; document.dispatchEvent(new Event("visibilitychange", { bubbles: true })); };
    window.__audios = [];
    const Real = window.Audio;
    window.Audio = function (src) {
      const a = new Real(src);
      const play = a.play;
      a.__calls = 0;
      a.__starts = 0; // a play() on a clip that already plays fires no play event
      a.addEventListener("play", () => a.__starts++);
      a.play = () => {
        a.__calls++;
        return a.__refuse ? Promise.reject(new DOMException("refused", "NotAllowedError")) : play.call(a);
      };
      window.__audios.push(a);
      return a;
    };
  });
  await awayPage.goto(`http://127.0.0.1:${PORT}/`);
  await awayPage.waitForFunction(() => window.__emberisle);
  await awayPage.getByTestId("title-card").waitFor();
  await awayPage.keyboard.press("Shift");
  await awayPage.mouse.click(8, 8); // the first press of each kind also starts the sound (sound.ts, unlock)
  const show = (visible) => awayPage.evaluate((v) => window.__show(v), visible);
  const clip = (file) => awayPage.evaluate((f) => {
    const a = window.__audios.find((x) => x.src.endsWith(f));
    return a && { paused: a.paused, ended: a.ended, t: a.currentTime, calls: a.__calls, starts: a.__starts };
  }, file);
  const live = async (file) => { const c = await clip(file); return !!c && !c.paused && c.t > 0; };
  const call = (fn, arg) => awayPage.evaluate(async ([f, a]) => { const m = await import("/src/lib/sound.ts"); return new Function("m", "a", `return (${f})(m, a)`)(m, a); }, [fn.toString(), arg]);
  const outside = (file) => awayPage.evaluate((f) => window.__audios.find((x) => x.src.endsWith(f)).pause(), file);
  // Stands still: paused, and the clock does not move for 400 ms.
  const still = async (file, why) => {
    const a = await clip(file);
    await sleep(400);
    const b = await clip(file);
    assert.ok(a.paused && b.paused && a.t === b.t, `${why}: ${file} stands still (${JSON.stringify([a, b])})`);
    return b.t;
  };
  const failed = [];
  const away = async (what, fn) => {
    // A clean start: visible, sound and music on, no long clip, the track playing.
    await show(true);
    await call((m) => { m.setMuted(false); m.setMusicOn(true); m.setMusicWanted(true); m.cancelForeground(); });
    // The case before may have left a short sound playing (the chime lasts longer than a fast case): stop it too.
    await awayPage.evaluate((track) => {
      for (const a of window.__audios) {
        a.__refuse = false;
        if (!a.src.endsWith(track)) a.pause();
      }
    }, TRACK);
    try {
      await awayPage.keyboard.press("Shift");
      await until(() => live(TRACK), "the track plays before the case");
      await fn();
      ok(`away: ${what}`);
    } catch (e) {
      failed.push(what);
      console.log(`FAIL away: ${what}: ${String(e.message).replace(/\s+/g, " ").slice(0, 600)}`);
    }
    await sleep(200); // outlasts the 150 ms burst gap, so the next case's clip is not dropped as a repeat
  };
  const LONG = [["game_start", "start"], ["match_point", "match"], ["game_lose", "outcome"], ["end_music", "end"]];

  await away("hidden, visible, hidden: the track stands still, then goes on from the same place", async () => {
    await show(false);
    const t = await still(TRACK, "hidden");
    await show(true);
    await until(() => live(TRACK), "the track goes on", 3000);
    const back = (await clip(TRACK)).t;
    assert.ok(back >= t && back < t + 2, `from the same place (${t} -> ${back})`);
    await until(async () => (await clip(TRACK)).t > back + 0.2, "its clock advances", 3000);
    await show(false);
    await still(TRACK, "hidden again");
  });
  await away("a pause from outside, on a visible page: the return or the next press brings the track back", async () => {
    await outside(TRACK);
    await still(TRACK, "interrupted");
    await awayPage.keyboard.press("Shift");
    await until(() => live(TRACK), "the next press brings it back", 3000);
    await outside(TRACK);
    await show(false);
    await show(true);
    await until(() => live(TRACK), "the return brings it back", 3000);
  });
  await away("a pause from outside while hidden: the return brings the track back", async () => {
    await show(false);
    await outside(TRACK);
    await show(true);
    await until(() => live(TRACK), "the return brings it back", 3000);
  });
  await away("the browser refuses on the return: the next press starts the track, once", async () => {
    await show(false);
    await still(TRACK, "hidden"); // also lets the pause event arrive, which would ask for a press by itself on a visible page
    await awayPage.evaluate((f) => { window.__audios.find((x) => x.src.endsWith(f)).__refuse = true; }, TRACK);
    await show(true);
    await sleep(100);
    const refused = await clip(TRACK);
    assert.ok(refused.paused, "refused: still silent");
    await awayPage.evaluate((f) => { window.__audios.find((x) => x.src.endsWith(f)).__refuse = false; }, TRACK);
    await awayPage.keyboard.press("Shift");
    await until(() => live(TRACK), "the next press starts it", 3000);
    // A clip plays before its play event arrives (up to 100 ms before, on a slow page), and the count goes by the events.
    await until(async () => (await clip(TRACK)).starts > refused.starts, "that start is counted", 3000);
    await awayPage.keyboard.press("Shift");
    await awayPage.mouse.click(8, 8);
    // A clip's events arrive in order: once this one is here, so is the play event of any start the two presses made.
    await awayPage.evaluate((f) => new Promise((done) => {
      const a = window.__audios.find((x) => x.src.endsWith(f));
      a.addEventListener("ratechange", done, { once: true });
      a.defaultPlaybackRate = a.defaultPlaybackRate === 1 ? 1.01 : 1; // changes no sound: it is read only when a clip loads
    }), TRACK);
    assert.equal((await clip(TRACK)).starts, refused.starts + 1, "later presses do not start it again");
  });
  for (const [name, role] of LONG) await away(`${name}: paused while hidden, goes on after, and a cut one stays silent`, async () => {
    const file = `${name}.mp3`;
    await call((m, a) => m.playForeground(...a), [name, role]);
    await until(() => live(file), `${name} plays`);
    await show(false);
    const t = await still(file, "hidden");
    await show(true);
    await until(() => live(file), `${name} goes on`, 3000);
    assert.ok((await clip(file)).t >= t, `${name} did not start over`);
    await show(false);
    await call((m) => m.cancelForeground());
    await show(true);
    await still(file, "cut while hidden");
  });
  await away("a long clip asked for while hidden never starts late, and takes the old one's place", async () => {
    await call((m) => m.playForeground("match_point", "match"));
    await until(() => live("match_point.mp3"), "match_point plays");
    await show(false);
    const { calls } = await clip("game_lose.mp3");
    await call((m) => m.playForeground("game_lose", "outcome"));
    await sleep(300);
    await show(true);
    await still("game_lose.mp3", "asked for while hidden");
    await still("match_point.mp3", "out of date");
    assert.equal((await clip("game_lose.mp3")).calls, calls, "never started");
  });
  await away("the first roll while hidden ends the start sting for good", async () => {
    await call((m) => m.playForeground("game_start", "start"));
    await until(() => live("game_start.mp3"), "game_start plays");
    await show(false);
    await call((m) => m.play("dice_land"));
    await until(async () => (await clip("drop_001.wav"))?.calls, "the dice sound");
    await show(true);
    await still("game_start.mp3", "after the roll");
  });
  await away("the end music still follows an outcome clip that was held while hidden", async () => {
    await call((m) => m.playForeground("game_lose", "outcome"));
    await until(() => live("game_lose.mp3"), "game_lose plays");
    await show(false);
    await call((m) => m.afterOutcome(() => m.playForeground("end_music", "end")));
    const { calls } = await clip("end_music.mp3");
    await call((m) => m.playForeground("sb_airhorn", "board"));
    await sleep(300);
    assert.equal((await clip("end_music.mp3")).calls, calls, "the end music waits");
    await show(true);
    await until(() => live("game_lose.mp3"), "game_lose goes on", 3000);
    await until(() => live("end_music.mp3"), "the end music follows it", 10_000);
  });
  await away("the end music, paused from outside, comes back at the next press", async () => {
    await call((m) => { m.setMusicWanted(false); m.playForeground("end_music", "end"); });
    await until(() => live("end_music.mp3"), "end_music plays");
    await outside("end_music.mp3");
    await still("end_music.mp3", "interrupted");
    await awayPage.keyboard.press("Shift");
    await until(() => live("end_music.mp3"), "the next press brings it back", 3000);
  });
  for (const [what, off] of [
    ["muted", (m) => m.setMuted(true)],
    ["music switched off", (m) => m.setMusicOn(false)],
    ["on the end screen", (m) => m.setMusicWanted(false)],
  ]) await away(`${what} while hidden: silent on the return, and after a press`, async () => {
    await call((m) => m.playForeground("end_music", "end"));
    await until(() => live("end_music.mp3"), "end_music plays");
    await show(false);
    await call(off);
    await call((m) => m.cancelForeground());
    await show(true);
    await awayPage.keyboard.press("Shift");
    await still(TRACK, what);
    await still("end_music.mp3", what);
  });
  await away("leaving the table while hidden: its long clip stays silent, the title's music goes on", async () => {
    await awayPage.evaluate(() => window.__emberisle.getState().startAi());
    await awayPage.waitForFunction(() => window.__emberisle.getState().screen === "play");
    await until(() => live("game_start.mp3"), "game_start plays");
    await show(false);
    await awayPage.evaluate(() => window.__emberisle.getState().goTitle());
    await awayPage.getByTestId("title-card").waitFor();
    await still(TRACK, "still hidden on the title");
    await show(true);
    await until(() => live(TRACK), "the title's music goes on", 3000);
    await still("game_start.mp3", "left the table");
  });
  await away("the your-turn chime and a soundboard clip still play while hidden", async () => {
    await show(false);
    await call((m) => { m.play("your_turn"); m.playForeground("sb_airhorn", "board"); });
    await until(() => live("your_turn.wav"), "the chime plays");
    await until(() => live("sb_airhorn.mp3"), "the soundboard clip plays");
    await show(true);
    await show(false);
    assert.ok(await live("sb_airhorn.mp3"), "a soundboard clip that was already playing is not paused");
  });
  await away("20 quick switches: one track, one long clip, both still playing", async () => {
    await call((m) => m.playForeground("end_music", "end"));
    await awayPage.evaluate(async () => {
      for (let i = 0; i < 20; i++) {
        window.__show(i % 2 === 1);
        if (i % 3 === 0) await new Promise((r) => setTimeout(r, 5));
      }
    });
    await until(async () => (await live(TRACK)) && (await live("end_music.mp3")), "both go on", 3000);
    const playingNow = await awayPage.evaluate(() => window.__audios.filter((a) => !a.paused && !a.ended).map((a) => a.src.split("/").at(-1)).sort());
    assert.deepEqual(playingNow, ["end_music.mp3", TRACK], "one track and one long clip");
  });
  await away("hidden while a long clip still loads: it goes on after, and its fallback stays silent", async () => {
    const got = await call(async (m) => {
      let fell = 0;
      m.playForeground("win", "outcome", 1, undefined, () => fell++);
      const a = window.__audios.find((x) => x.src.endsWith("pluck_001.wav"));
      const loading = a.readyState < 3;
      window.__show(false);
      await new Promise((r) => setTimeout(r, 300));
      const heldAt = a.paused;
      window.__show(true);
      await new Promise((r) => { a.onended = r; setTimeout(r, 5000); });
      return { loading, heldAt, ended: a.ended, fell };
    });
    assert.deepEqual(got, { loading: true, heldAt: true, ended: true, fell: 0 });
  });
  assert.deepEqual(failed, [], "every case of leaving the app and coming back passes");

  assert.deepEqual(errors, [], "no console errors");
  ok("zero console errors");
  console.log("music-prove: pass");
} catch (e) {
  console.error(e);
  code = 1;
} finally {
  await browser.close();
  await vite.close();
  process.exit(code);
}
