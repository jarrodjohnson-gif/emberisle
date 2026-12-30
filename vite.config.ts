import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, type HtmlTagDescriptor, type Plugin } from "vite";
// Plain JS plugin. The build throws if a Three shader key it blanks has moved.
// @ts-expect-error scripts/trim-island-shaders.mjs has no declaration file.
import { trimIslandShaders } from "./scripts/trim-island-shaders.mjs";
// #3088: keeps the build this one replaces, for pages still open on it.
// @ts-expect-error server/keep-build.mjs has no declaration file.
import { keepPreviousBuild } from "./server/keep-build.mjs";

// #543: the island is dynamic-imported, so the browser learns its file only once the index has run. The built page names it
// up front instead (the island sits behind every screen), and, for a reload with a held seat, the online chunk too: they
// download and compile off the main thread while the index runs, and the import() that follows finds them in memory.
function preloadChunks(): Plugin {
  let base = "/";
  return {
    name: "emberisle-preload-chunks",
    apply: "build",
    configResolved(c) {
      base = c.base;
    },
    transformIndexHtml: {
      order: "post",
      handler(html, ctx) {
        const file = (name: string) => Object.keys(ctx.bundle ?? {}).find((f) => new RegExp(`^assets/${name}-[\\w-]+\\.js$`).test(f));
        const island = file("IslandCanvas");
        const online = file("online");
        // #1857: three.js sits in its own chunk now that the lazy soft-shadow chunk shares it; fetch it beside the island, not after it.
        const three = file("three.core");
        const loading = file("LoadingScreen");
        if (!island || !online || !loading) throw new Error("emberisle-preload-chunks: the IslandCanvas, online or LoadingScreen chunk is missing from the build");
        // #3152: a stylesheet in the head holds back the first paint, so on a slow connection index.html's wordmark waited for it.
        // At the end of the body it does not, and the main script still waits for it.
        const css = /\n *(<link rel="stylesheet"[^>]*>)/.exec(html);
        if (!css) throw new Error("emberisle-preload-chunks: the built page has no stylesheet link");
        const tags: HtmlTagDescriptor[] = [
          { tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href: `${base}${island}` }, injectTo: "head" },
          ...(three ? [{ tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href: `${base}${three}` }, injectTo: "head" as const }] : []),
          // #1281: the loading screen is the first thing a fresh visit shows.
          { tag: "link", attrs: { rel: "modulepreload", crossorigin: true, href: `${base}${loading}` }, injectTo: "head" },
          {
            tag: "script",
            children: `try{if(localStorage.getItem("emberisle-seat")){var l=document.createElement("link");l.rel="modulepreload";l.crossOrigin="";l.href="${base}${online}";document.head.appendChild(l)}}catch(e){}`,
            injectTo: "head",
          },
        ];
        return { html: html.replace(css[0], "").replace("</body>", () => `  ${css[1]}\n  </body>`), tags };
      },
    },
  };
}

// #834: the commit and build time the Table menu shows. A source download has no git, so the commit reads "dev".
function buildSha(): string {
  try {
    if (!existsSync(new URL("./.git", import.meta.url))) return "dev";
    return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: new URL(".", import.meta.url), stdio: ["ignore", "pipe", "ignore"], encoding: "utf8" }).trim();
  } catch {
    return "dev";
  }
}

// #1262: Ruffle and the Sandwich Stacker SWF are files under /minigames/, not JS imports. The build copies them into
// dist/minigames/ (source maps left out); the dev server reads the same paths from node_modules and docs/spike/928.
const RUFFLE_DIR = fileURLToPath(new URL("./node_modules/@ruffle-rs/ruffle/", import.meta.url));
const SWF_FILE = fileURLToPath(new URL("./docs/spike/928/sandwichStacker.swf", import.meta.url));
const MINIGAME_TYPES: Record<string, string> = { ".js": "text/javascript", ".wasm": "application/wasm", ".swf": "application/x-shockwave-flash" };
function minigameFiles(): Map<string, string> {
  const files = new Map<string, string>([["sandwichStacker.swf", SWF_FILE]]);
  for (const f of readdirSync(RUFFLE_DIR)) {
    if (f.endsWith(".map") || !statSync(RUFFLE_DIR + f).isFile()) continue;
    files.set(`ruffle/${f}`, RUFFLE_DIR + f);
  }
  return files;
}
const packBrotli = promisify(brotliCompress);
const packGzip = promisify(gzip);
function minigames(): Plugin {
  return {
    name: "emberisle-minigames",
    async generateBundle() {
      const jobs: Promise<void>[] = [];
      for (const [name, file] of minigameFiles()) {
        const body = readFileSync(file);
        this.emitFile({ type: "asset", fileName: `minigames/${name}`, source: body });
        if (name.endsWith(".wasm")) {
          // #3158: pack the 14 MB Ruffle .wasm files once at build time so the host streams ~4 MB (br) or ~5 MB (gz).
          jobs.push(
            packBrotli(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 6, [constants.BROTLI_PARAM_SIZE_HINT]: body.length } })
              .then((source) => { this.emitFile({ type: "asset", fileName: `minigames/${name}.br`, source }); }),
            packGzip(body, { level: 9 })
              .then((source) => { this.emitFile({ type: "asset", fileName: `minigames/${name}.gz`, source }); }),
          );
        }
      }
      await Promise.all(jobs);
    },
    configureServer(server) {
      const files = minigameFiles();
      server.middlewares.use("/minigames", (req, res, next) => {
        let name = "";
        try {
          // A bare "%" in the path throws. That request is not a minigame file.
          name = decodeURIComponent((req.url ?? "").split("?")[0]!).slice(1); // split always returns at least one string
        } catch {
          return next();
        }
        const file = files.get(name);
        if (!file) return next();
        const ext = file.slice(file.lastIndexOf("."));
        res.setHeader("content-type", MINIGAME_TYPES[ext] ?? "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
  };
}

export default defineConfig({
  // #1877: drop built-in Three shader programs the island never compiles. See scripts/trim-island-shaders.mjs.
  plugins: [react(), tailwindcss(), preloadChunks(), minigames(), trimIslandShaders(), keepPreviousBuild()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  define: {
    __BUILD_SHA__: JSON.stringify(buildSha()),
    __BUILD_TIME__: JSON.stringify(new Date().toISOString()),
  },
  build: {
    // #2941: no modulepreload polyfill in index (about 0.3 kB gzip). A browser without modulepreload (Safari before 17)
    // skips the early fetch of the preload links and loads each chunk when it is imported.
    modulePreload: { polyfill: false },
    rolldownOptions: {
      output: {
        // #488: everything the first paint imports stays in the index chunk. Left alone, rolldown moves modules shared by the
        // index and two lazy chunks (the store, the button, ...) into a common chunk of their own, which the index would
        // then load anyway. The lazy chunks hold only what the index does not (src/components/game/chunks.ts), and stay
        // plain dynamic entries with named exports, which a retry under a fresh URL relies on (src/lib/lazy.ts). The one
        // module both lazy chunks share and the index does not (the lucide Minus icon) gets a chunk of its own, `minus`.
        codeSplitting: { groups: [{ name: "index", tags: ["$initial"] }] },
      },
    },
  },
});
