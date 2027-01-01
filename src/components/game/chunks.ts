// #488: the lazily loaded UI chunks and their mount-site components. The lobby, the chat dock and the reactions only
// render online, so they stay out of the first-load index as one chunk: a pointer or focus on Host, Join or Watch, a
// join or watch link and a saved seat's rejoin fetch it, and the lobby renders from it, so the dock is already in memory
// when the table renders. The sheets (How to play, the trade panel, the win screen) open on demand and load as another
// chunk, fetched on idle by the title and the table; the fortune tray (#423) rides with them. The turn and gain moments
// are a third, asked for when the table first renders them, long before the first good arrives.
import { useEffect } from "react";
import { chunk } from "@/lib/lazy";
import { extrasRow, useGame } from "@/lib/game/store";

export const online = chunk(() => import("@/components/game/online"));
export const Lobby = online.pick((m) => m.Lobby);
export const HostingCard = online.pick((m) => m.HostingCard);
export const ChatControls = online.pick((m) => m.ChatControls);
export const ChatDock = online.pick((m) => m.ChatDock);
export const SeatBubbles = online.pick((m) => m.SeatBubbles);
export const ConnectionOverlay = online.pick((m) => m.Health);
// The host's turn timer is online only, so it rides with the online chunk the HUD already waits on for the chat dock.
export const TurnCountdown = online.pick((m) => m.TurnCountdown);

// #833: title-only list and mode controls share a lazy load; private Host/Join remain available in the index.
export const openTables = chunk(() => import("@/components/game/OpenTables"));
export const OpenTables = openTables.pick((m) => m.OpenTables);
export const OpenModeToggle = openTables.pick((m) => m.OpenModeToggle);
// #2993: the Table menu's open panel; the title fetches it on idle, and TableMenu as the table starts (a rejoin).
export const tableMenuPanel = chunk(() => import("@/components/game/TableMenuPanel"));
export const TableMenuPanel = tableMenuPanel.pick((m) => m.TableMenuPanel);
// #669: the Sound panel in the Table menu; the menu asks for it when it opens, so it is in memory before Sound is pressed.
export const soundSheet = chunk(() => import("@/components/game/SoundSheet"));
export const SoundSheet = soundSheet.pick((m) => m.SoundSheet);
// The full game log, a sheet opened from the Table menu (docs/design/end-of-game); fetched with the Sound panel as the menu opens.
export const gameLog = chunk(() => import("@/components/game/GameLog"));
export const GameLog = gameLog.pick((m) => m.GameLog);
// #3343: the How to play blocks after the first; HowTo fetches it as the sheets land.
export const setupReference = chunk(() => import("@/components/game/SetupReference"));
export const SetupReference = setupReference.pick((m) => m.SetupReference);
// #766: the title's profile sheet and its profile client load only when Profile is pointed at, focused or pressed.
export const profileSheet = chunk(() => import("@/components/game/ProfileSheet"));
export const ProfileSheet = profileSheet.pick((m) => m.ProfileSheet);
// #766 slice 2: its Edit profile and Change PIN forms load when the sheet opens one of them.
export const profileForms = chunk(() => import("@/components/game/ProfileForms"));
export const ProfileForms = profileForms.pick((m) => m.ProfileForms);
// #767: its Wins and History views load when the sheet opens one of them.
export const profileRecords = chunk(() => import("@/components/game/ProfileRecords"));
export const ProfileRecords = profileRecords.pick((m) => m.ProfileRecords);
// #1437: its recovery code screens; fetched as the sheet opens, and waited for before a request that answers with a code.
export const profileRecovery = chunk(() => import("@/components/game/ProfileRecovery"));
export const ProfileRecovery = profileRecovery.pick((m) => m.ProfileRecovery);

export const sheets = chunk(() => import("@/components/game/sheets"));
export const CostCard = sheets.pick((m) => m.CostCard);
export const FortuneTray = sheets.pick((m) => m.FortuneTray);
export const HowTo = sheets.pick((m) => m.HowTo);
// #1609: everything in the title's Game options loads as it opens. The extras' words ride with it. Their line in the tray is
// a chunk of its own, for a game with an extra on; it loads with that game's rules (store.ts).
export const options = chunk(() => import("@/components/game/options"));
export const GameOptions = options.pick((m) => m.GameOptions);
export const ExtrasNote = options.pick((m) => m.ExtrasNote);
export const WayfarerOptions = chunk(() => import("@/components/game/WayfarerOptions")).pick((m) => m.WayfarerOptions);
export const ExtrasRow = extrasRow.pick((m) => m.ExtrasRow);
export const TradePanel = sheets.pick((m) => m.TradePanel);
export const WinScreen = sheets.pick((m) => m.WinScreen);
// #1539: the Build list opens from the tray's Build button; fetched on idle with the sheets.
export const buildList = chunk(() => import("@/components/game/BuildList"));
export const BuildList = buildList.pick((m) => m.BuildList);
// #1665: the player menu opens from a seat card or chip; fetched on idle with the sheets once the table is up.
export const playerMenu = chunk(() => import("@/components/game/PlayerMenu"));
export const PlayerMenu = playerMenu.pick((m) => m.PlayerMenu);
// #748: the win screen's compact list on touch and narrow screens; the win screen fetches it on phones as the table starts.
export const winList = chunk(() => import("@/components/game/WinList"));
export const WinList = winList.pick((m) => m.WinList);
// #3236: the "While you waited" words; the HUD fetches them on idle, long before a second turn can show them.
export const waitedGoods = chunk(() => import("@/components/game/WaitedGoods"));
export const WaitedGoods = waitedGoods.pick((m) => m.WaitedGoods);
// #1452 and #1453: the results screen's awards and dice strip; the win screen fetches it as the table starts.
export const resultsStory = chunk(() => import("@/components/game/ResultsStory"));
export const Award = resultsStory.pick((m) => m.Award);
export const DiceStrip = resultsStory.pick((m) => m.DiceStrip);
// #541: the 2 s win moment before the results; the win screen fetches it as the table starts.
export const winMoment = chunk(() => import("@/components/game/WinMoment"));
export const WinMoment = winMoment.pick((m) => m.WinMoment);
// #1411: a guest's I'll play again and the win screen's count; the win screen fetches it as an online table starts.
export const playAgain = chunk(() => import("@/components/game/PlayAgain"));
export const WantAgain = playAgain.pick((m) => m.WantAgain);
export const WantCount = playAgain.pick((m) => m.WantCount);

// The island behind every screen (#543 preloads it). #1281: one load through the chunk loader, shared by the canvas and the
// loading screen, so a failed download is retried under a fresh URL by Try again instead of leaving the screen stuck.
export const island = chunk(() => import("@/components/scene/IslandCanvas"));

// #1281: the startup loading screen, preloaded by the built page beside the index (vite.config.ts).
export const loadingScreen = chunk(() => import("@/components/game/LoadingScreen"));
export const LoadingScreen = loadingScreen.pick((m) => m.LoadingScreen);

export const moments = chunk(() => import("@/components/game/moments"));
export const TurnMoment = moments.pick((m) => m.TurnMoment);
// #3346: the line for a player who leaves, comes back or is played by a bot, and the seconds on their chip.
export const AwayCount = moments.pick((m) => m.AwayCount);
export const MyNumbers = moments.pick((m) => m.MyNumbers);
export const FirstGameCoach = moments.pick((m) => m.FirstGameCoach);
export const GapRoom = moments.pick((m) => m.GapRoom);
export const SetupPipHints = moments.pick((m) => m.SetupPipHints);
// #721: a bot's line in the centre, with its feed and queue; asked for when the table first renders it.
export const BotMoment = chunk(() => import("@/components/game/BotMoment")).pick((m) => m.BotMoment);
// #3238: a bot's two-word reaction at its own seat, with the rules that pick the line; asked for with the table.
export const BotReaction = chunk(() => import("@/components/game/BotReaction")).pick((m) => m.BotReaction);

// #1285: trade toast and loss bars (discard, steal) moved out of initial index chunk.
export const tradeToast = chunk(() => import("@/components/game/TradeToast"));
export const TradeToast = tradeToast.pick((m) => m.TradeToast);

export const losses = chunk(() => import("@/components/game/losses"));
export const DiscardBar = losses.pick((m) => m.DiscardBar);
export const TakeFromBar = losses.pick((m) => m.TakeFromBar);

// A sibling of the lazy dock or panel inside its Suspense boundary: its effect runs on the commit that lands them, which is
// a commit later than the chatOpen or tradeOpen flip when the chunk was still loading, so the island measures the hole again.
export function ChromeLanded() {
  useEffect(() => useGame.getState().chromeLanded(), []);
  return null;
}
