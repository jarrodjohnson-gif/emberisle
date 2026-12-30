// The text of a `state` message (#3124): the same bytes as JSON.stringify(msg), but the board and the log become text once
// per push, not once per player.
//
// `texts` is one push's memory: a Map from an object to its text. pushState makes it and drops it. The key is the object
// itself, so a text is reused only for the very same object. A list made for one viewer, like the hexes behind fog, is
// another object and gets its own text. Nothing may change the game while a push runs.
// Only these four fields are ever looked up. Hands, legal moves and the feed are turned into text for each message.
// The text is put together field by field, with no placeholder to replace, so no name or log line can be mistaken for one.
const SHARED = new Set(["hexes", "vertices", "edges", "log"]);

export function stateText(msg, texts) {
  return objectText(msg, (key, value) => (key === "game" ? objectText(value, (k, v) => (SHARED.has(k) ? once(v, texts) : JSON.stringify(v))) : JSON.stringify(value)));
}

// Like JSON.stringify, a field whose value has no text (undefined) is left out.
function objectText(object, textOf) {
  let out = "";
  for (const key of Object.keys(object)) {
    const text = textOf(key, object[key]);
    if (text !== undefined) out += `${out ? "," : ""}${JSON.stringify(key)}:${text}`;
  }
  return `{${out}}`;
}

function once(value, texts) {
  let text = texts.get(value);
  if (text === undefined) texts.set(value, (text = JSON.stringify(value)));
  return text;
}
