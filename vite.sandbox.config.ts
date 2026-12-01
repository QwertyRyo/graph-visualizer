import { createReadStream, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { PYODIDE_FILES, PYODIDE_PATH, PYODIDE_VERSION, sandboxHeaders } from "./sandbox/site.ts";

// The sandbox site (port 5174 locally, <project>-sandbox.web.app deployed): the page that runs
// Python for the app. `npm run dev` starts it next to the app; `npm run build:sandbox` builds it
// to dist-sandbox/. See sandbox/site.ts.

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const pyodideDirectory = here("./node_modules/pyodide/");

const CONTENT_TYPES: Record<string, string> = {
  mjs: "text/javascript; charset=utf-8",
  wasm: "application/wasm",
  zip: "application/zip",
  json: "application/json; charset=utf-8",
};

// Pyodide is served from this site, pinned, and never from a CDN
function selfHostedPyodide(): Plugin {
  const installed = JSON.parse(readFileSync(`${pyodideDirectory}package.json`, "utf8")).version;
  if (installed !== PYODIDE_VERSION) {
    throw new Error(`node_modules has pyodide ${installed}, but sandbox/site.ts pins ${PYODIDE_VERSION}: update PYODIDE_VERSION`);
  }
  const files: readonly string[] = PYODIDE_FILES;
  return {
    name: "self-hosted-pyodide",
    configureServer(server) {
      server.middlewares.use(PYODIDE_PATH, (request, response, next) => {
        const name = (request.url ?? "").split("?")[0].replace(/^\//, "");
        if (!files.includes(name)) return next();
        response.setHeader("Content-Type", CONTENT_TYPES[name.split(".").pop()!]);
        createReadStream(`${pyodideDirectory}${name}`).pipe(response);
      });
    },
    generateBundle() {
      for (const name of files) {
        this.emitFile({ type: "asset", fileName: `${PYODIDE_PATH.slice(1)}${name}`, source: readFileSync(`${pyodideDirectory}${name}`) });
      }
    },
  };
}

// the deployed site gets the same headers from firebase.json
function developmentHeaders(): Plugin {
  const headers = Object.entries(sandboxHeaders("development"));
  return {
    name: "sandbox-headers",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((_request, response, next) => {
        for (const [name, value] of headers) response.setHeader(name, value);
        next();
      });
    },
  };
}

export default defineConfig({
  root: here("./sandbox"),
  publicDir: false,
  plugins: [developmentHeaders(), selfHostedPyodide()],
  server: {
    port: 5174,
    strictPort: true,
    // Access-Control-Allow-Origin: * comes from sandboxHeaders, for requests from the opaque origin
    cors: false,
  },
  // Pyodide finds its own files by URL; pre-bundling would move it
  optimizeDeps: { exclude: ["pyodide"] },
  build: {
    outDir: here("./dist-sandbox"),
    emptyOutDir: true,
    target: "es2023",
    rolldownOptions: {
      input: { index: here("./sandbox/index.html"), "python.worker": here("./sandbox/runtimes/python.worker.ts") },
      output: {
        // the page starts the worker by this fixed URL (WORKER_PATHS in sandbox/site.ts)
        entryFileNames: (chunk) => (chunk.name === "python.worker" ? "python.worker.js" : "assets/[name]-[hash].js"),
      },
    },
  },
});
