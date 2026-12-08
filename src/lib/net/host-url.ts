// ?host=wss://play.example.com wins (the browser's host.txt). In `npm run dev` the page is on Vite (8080)
// and the host on 8787. A built page was served by the host itself, so it dials the address it came from.
export function hostUrl(
  loc: { protocol: string; hostname: string; host: string; search: string },
  dev: boolean = import.meta.env?.DEV ?? false,
): string {
  return (
    new URLSearchParams(loc.search).get("host") ||
    `ws${loc.protocol === "https:" ? "s" : ""}://${dev ? `${loc.hostname}:8787` : loc.host}`
  );
}
