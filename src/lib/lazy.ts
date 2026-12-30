// #488: UI that is online-only or rarely opened lives in its own chunk, so the first-load index stays inside its budget.
// `chunk(load)` wraps one dynamic import. `prefetch()` fetches it early and quietly (on idle, or on hover/focus of the
// trigger); `pick(select)` makes a component for one export. Once the module is loaded the component renders it on its
// first pass with no suspended frame, so a prefetched chunk never shows a blank frame or a fallback. Until then it
// suspends on the shared load; a failed load reaches the LazyBoundary around it and is forgotten there (or a second later
// if only a prefetch asked), so the next open or mount tries the network again.
import { Component, createElement, Suspense, use, type ComponentType, type ReactNode } from "react";
import { JOIN_CODE } from "@/lib/net/proto";

// A promise React's `use` can read without suspending once it has settled: it carries its own status, as React's thenable
// protocol allows, so a loaded chunk renders synchronously on every later pass (React must see `use` called on each pass).
type Tracked<M> = Promise<M> & { status?: "fulfilled" | "rejected"; value?: M; reason?: unknown; waited?: boolean };

// Optional non-React imports may own their recovery instead of reloading a playable page.
// Ownership lasts through settlement, including a cancelled caller whose network request is still pending.
const chunkRecoveries = new Set<(url: string) => boolean>();
export function withChunkRecovery<M>(load: () => Promise<M>, owns: (url: string) => boolean): Promise<M> {
  const entry = (url: string) => owns(url);
  chunkRecoveries.add(entry);
  return Promise.resolve().then(load).finally(() => chunkRecoveries.delete(entry));
}
// A promise `use` reads at once, with no suspended pass.
const settled: Tracked<void> = Object.assign(Promise.resolve(), { status: "fulfilled" as const });

// The boundary that catches a chunk's failure forgets it, so the next mount asks the network: keyed by the error thrown.
const caught = new WeakMap<object, () => void>();
// #3135: the file a failed chunk asked for, read off its import, for a browser whose error does not name it (Safari).
const files = new WeakMap<object, string | undefined>();

export function chunk<M>(load: () => Promise<M>, recover?: RegExp) {
  let pending: Tracked<M> | undefined;
  // The browser remembers a module that failed to fetch for the life of the page, so a plain retry of the same URL fails at
  // once without touching the network. The failure names the URL (Chromium and Firefox do; for Safari it is read off the
  // import, #3090), and the retry asks for the same file under a fresh query, which the server ignores.
  let failedUrl: string | undefined;
  let retries = 0;
  const fetchChunk = (): Promise<M> =>
    failedUrl ? import(/* @vite-ignore */ `${failedUrl}${failedUrl.includes("?") ? "&" : "?"}retry=${++retries}`) : load();
  const preload = () => {
    if (pending) return pending;
    const p: Tracked<M> = fetchChunk().then(
      (m) => {
        p.status = "fulfilled";
        p.value = m;
        return m;
      },
      (e: unknown) => {
        p.status = "rejected";
        p.reason = e;
        // The rejected load stays: React re-renders whatever suspended on it as soon as it settles, and that render has to
        // reach the error boundary, not ask the network again. The boundary forgets it once caught; a failed prefetch
        // nobody rendered on is forgotten a second later (or by the first mount that meets it, below).
        const forget = () => {
          if (pending === p) pending = undefined;
        };
        setTimeout(forget, 1000);
        const file = /[\w-]+\.js/.exec(String(load))?.[0];
        if (typeof e === "object" && e !== null) {
          caught.set(e, forget);
          files.set(e, file);
        }
        // Every chunk of a build lies in the same folder as this one.
        failedUrl = chunkUrl(e) ?? failedUrl ?? (file && new URL(file, import.meta.url).href);
        throw e;
      },
    );
    return (pending = p);
  };
  // Resolves true once the chunk is in memory, false if the load failed.
  const prefetch = () => preload().then(() => true, () => false);
  // The load a render waits on. A failed prefetch no render waited on (the table's idle one, with the win screen mounting at
  // game over) is dropped, and this render asks the network. A failure a render waited on has to reach the boundary, which
  // forgets it.
  const current = () => {
    let p = preload();
    if (p.status === "rejected" && !p.waited) {
      pending = undefined;
      p = preload();
    }
    if (!p.status) p.waited = true;
    return p;
  };
  const pick = <P extends object>(select: (m: M) => ComponentType<P>) =>
    function Lazy(props: P) {
      // React's type for `use` wants one settled shape at a time; the promise reports whichever it is in at run time.
      return createElement(select(use(current() as Promise<M>)), props);
    };
  // #1695: for a parent that holds its first paint until this chunk has run or failed: a promise for `use` that never rejects,
  // to keep across renders, already settled once the chunk has (a failure is still the boundary's around its component).
  const ready = (): Promise<void> => {
    const p = current();
    return p.status ? settled : p.then(() => {}, () => {});
  };
  // Non-React callers share the same cache and failed-URL retry as the UI.
  // A recovering load is a plain promise (no `status`): its callers wait on it rather than read it at once.
  const loadModule = (): Tracked<M> => {
    if (pending?.status === "rejected") pending = undefined;
    if (!recover) return preload();
    // Only opt-in non-React loads own stale-chunk recovery. Match this build's exact preload path;
    // retry queries may change, but another asset or another origin stays outside this request.
    return withChunkRecovery(preload, (url) => {
      try {
        const asset = new URL(url, location.href);
        return asset.origin === location.origin && recover.test(asset.pathname) &&
          [...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"],link[rel="preload"][as="script"]')]
            .some((link) => new URL(link.href).pathname === asset.pathname);
      } catch { return false; }
    });
  };
  return { prefetch, pick, ready, load: loadModule };
}

// #3090: a part the game plays on without (stickers, sounds, soft shadows). It never rejects: a failed load gives null. After a
// failure nothing asks the network again for 2 s, then 4 s, then 8 s each time, however many callers there are, and callers
// that ask together share one request.
//   now()              the module, or null when it failed or the wait is still on: for a sound, which must not play late.
//   until(alive)       waits and asks again, five requests at most, while alive() holds: for what stays on screen.
export function steady<M>(load: () => Promise<M>) {
  const part = chunk(load);
  let asking: Promise<M | null> | undefined;
  let gap = 0;
  let next = 0;
  const now = (): Promise<M | null> =>
    (asking ??= Date.now() < next
      ? undefined
      : part.load().catch(() => {
          asking = undefined;
          gap = Math.min(gap * 2 || 2000, 8000);
          next = Date.now() + gap;
          return null;
        })) ?? Promise.resolve(null);
  const until = async (alive: () => boolean) => {
    for (let tries = 5; tries > 0 && alive(); tries--) {
      for (let wait; (wait = next - Date.now()) > 0; ) await new Promise((r) => setTimeout(r, wait));
      const m = alive() ? await now() : null;
      if (m) return m;
    }
    return null;
  };
  return { now, until };
}

// #1281: the startup loading screen's real progress, set by the island as it comes up (first frame drawn, Hex Jelly scenes
// in, shore in; a load that gives up counts as done, as the game plays on without it), and the push's camera lift, which
// the island reads each title frame. It lives in the index, so neither lazy chunk imports the other. `intro`: the loading
// screen is up, so the island's one-time GPU probe waits (#1385).
export const boot = { drawn: false, scenes: false, shore: false, lift: 0, intro: false };

// Prefetch when the browser is idle (within 2 s even while the island keeps every frame busy), or after a short delay
// where requestIdleCallback is missing (Safari).
export function preloadOnIdle(prefetch: () => void) {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(prefetch, { timeout: 2000 });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(prefetch, 300);
  return () => window.clearTimeout(id);
}

// Suspense plus an error boundary for a lazy chunk. While it loads nothing shows (a prefetched chunk never gets here); if
// it fails, `failed` shows instead: null for a dock or a sheet, so the rest of the table stands. A failed chunk tries
// again when `retryKey` changes (the next open) or on the next mount.
type BoundaryProps = { failed: ReactNode; retryKey?: string; children: ReactNode };
export class LazyBoundary extends Component<BoundaryProps, { failed: boolean; retryKey?: string | undefined }> {
  override state = { failed: false, retryKey: this.props.retryKey };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(e: unknown) {
    if (typeof e === "object" && e !== null) caught.get(e)?.();
  }
  static getDerivedStateFromProps(props: BoundaryProps, state: { failed: boolean; retryKey?: string }) {
    return props.retryKey !== state.retryKey ? { failed: false, retryKey: props.retryKey } : null;
  }
  override render() {
    if (this.state.failed) return this.props.failed;
    return createElement(Suspense, { fallback: null }, this.props.children);
  }
}

// The URL a failed chunk load names (Chromium and Firefox name it; Safari does not), without any retry query. Dev serves the
// source files (.ts, .tsx), so the retry works there too; the stale-deploy reload below only runs on a build, because only
// the built preload helper fires `vite:preloadError`.
export function chunkUrl(e: unknown): string | undefined {
  return /(https?:\/\/[^\s'"]+\.(?:[cm]?js|tsx?))/.exec(String(e))?.[1]?.split("?")[0];
}

// A focused text field means the user is typing (a join code); a reload would throw that away.
function typing() {
  const el = document.activeElement;
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable || el instanceof HTMLTextAreaElement) return true;
  return el instanceof HTMLInputElement && !/^(button|submit|reset|checkbox|radio|range|color|file|image)$/.test(el.type);
}

export { JOIN_CODE };

// The focus change that releases a held reload can be the press on Join or Host, which the reload then swallows. The join
// field's value rides the reload in the URL (as a join link does) so the field refills: a valid code replaces whatever link
// the URL held, and a cleared or partial field drops it.
function keepJoinCode() {
  const field = document.querySelector<HTMLInputElement>('input[aria-label="Join code"]');
  if (!field) return;
  const url = new URL(location.href);
  const code = field.value;
  if (JOIN_CODE.test(code)) {
    if (url.searchParams.get("watch")?.toUpperCase() !== code) {
      url.searchParams.delete("watch");
      url.searchParams.set("code", code);
    }
  } else {
    url.searchParams.delete("watch");
    url.searchParams.delete("code");
  }
  history.replaceState(history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

// A chunk that fails to load on a page that is still at the title is most likely a stale page after a new deploy: the
// hashed chunk it asks for is gone. Reload once per failing URL, on Vite's own failure event; the session remembers the
// URLs it has reloaded for, so a chunk the network keeps refusing never loops, while a later deploy (new URLs) gets its one
// reload too. `when()` keeps a page that holds a game from reloading over a blip. Storage can be blocked; then the page
// never reloads itself.
// #3135: leaving the page (a reload, a link, Back) also makes Safari's engine fail every chunk still on its way, before
// `pagehide`. A reload then cuts off the leaving and spends the file's one reload. So the page first asks the host for
// itself: a page being left is gone before the answer, or gets none. `beforeunload`, where the browser sends it (Safari on
// an iPhone is said not to), holds the question for LEAVE_MS, for a slow leave to another site. Nothing is forgotten
// meanwhile, so a page that stays after all, or comes back with the Back button, still gets its reload.
const LEAVE_MS = 10_000;
const RELOADED_KEY = "emberisle-chunk-reloaded";
export function reloadOnStaleChunk(when: () => boolean) {
  let waiting = false;
  const attempt = (url: string) => {
    if (!when()) return;
    if (typing()) {
      if (waiting) return;
      waiting = true;
      document.addEventListener(
        "focusout",
        () => {
          waiting = false;
          // focusout fires before the next element is focused; look once focus has settled.
          setTimeout(() => attempt(url), 0);
        },
        { once: true },
      );
      return;
    }
    try {
      const done: string[] = JSON.parse(sessionStorage.getItem(RELOADED_KEY) ?? "[]");
      if (done.includes(url)) return;
      sessionStorage.setItem(RELOADED_KEY, JSON.stringify([...done, url]));
    } catch {
      return;
    }
    keepJoinCode();
    location.reload();
  };
  const failed = new Set<unknown>();
  let left = -LEAVE_MS;
  const leaving = () => Math.max(0, left + LEAVE_MS - performance.now());
  const check = async () => {
    let stays = false;
    for (let wait = 500; when() && !stays; wait = 5000) {
      await new Promise((resolve) => setTimeout(resolve, Math.max(wait, leaving())));
      stays = await fetch(location.href, { method: "HEAD", cache: "no-store" }).then((r) => r.ok, () => false);
      // A stalled network can let this answer and the new page through together: the new page gets a second to take over.
      if (stays) await new Promise((resolve) => setTimeout(resolve, 1000));
      stays &&= !leaving();
    }
    const errors = [...failed];
    failed.clear();
    for (const e of errors) attempt(chunkUrl(e) ?? files.get(e as object) ?? "?");
  };
  const onError = (event: Event) => {
    const e = (event as Event & { payload?: unknown }).payload;
    const url = chunkUrl(e) ?? "?";
    if ([...chunkRecoveries].some((owns) => owns(url))) return;
    if (failed.add(e).size === 1) void check();
  };
  const onLeave = () => {
    left = performance.now();
  };
  window.addEventListener("vite:preloadError", onError);
  window.addEventListener("beforeunload", onLeave);
  return () => {
    window.removeEventListener("vite:preloadError", onError);
    window.removeEventListener("beforeunload", onLeave);
  };
}
