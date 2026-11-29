export const EXTRA_FILES = {
  // The chat soundboard (server/chat.mjs SOUNDBOARD): a tap plays on every seat's page. Loaded on first use (#1987).
  sb_wololo: "sb_wololo.mp3",
  sb_win_reaction: "sb_win_reaction.mp3",
  sb_airhorn: "sb_airhorn.mp3",
  sb_quit_touchin: "sb_quit_touchin.mp3",
  sb_only_wood: "sb_only_wood.mp3",
  sb_plump_sheep: "sb_plump_sheep.mp3",
  sb_perfect: "sb_perfect.mp3",
  // Keep game sound mappings from store.ts and mixer coverage after removing their soundboard chips (#1131).
  board_plop: "plop.wav",
  board_pluck: "pluck_001.wav",
  sheep_for_wood: "sheep_for_wood.mp3",
  stone_for_wood: "stone_for_wood.mp3",
  three_wood: "three_wood.mp3",
  daking_wood: "daking_wood.mp3",
  lucke_diggler: "lucke_diggler.mp3",
  corn_no: "corn_no.mp3",
  isaac_win: "isaac_win.mp3",
  sb_nice_sheep: "sb_nice_sheep.mp3",
  sb_sheep_please: "sb_sheep_please.mp3",
  sb_grain_please: "sb_grain_please.mp3",
  sb_brick_please: "sb_brick_please.mp3",
  sb_real_badman: "sb_real_badman.mp3",
  sb_gong: "sb_gong.mp3",
  tap_pasture: "tap_pasture.mp3",
} as const;

export type ExtraSoundName = keyof typeof EXTRA_FILES;
