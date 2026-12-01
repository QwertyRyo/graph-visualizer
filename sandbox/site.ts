// The sandbox site: where Python runs, on a different site from the app, so the browser keeps
// user code away from the app's login and storage. Shared by the app, the sandbox page, both Vite
// configs and judge-api; no imports, so each of them can load it.

export type SiteMode = "development" | "production";

export const SANDBOX_ORIGINS = {
  development: "http://localhost:5174",
  production: "https://graph-visualizer-197db-sandbox.web.app",
} as const satisfies Record<SiteMode, string>;

export const APP_ORIGINS = {
  development: ["http://localhost:5173"],
  production: ["https://graph-visualizer-197db.web.app", "https://graph-visualizer-197db.firebaseapp.com"],
} as const satisfies Record<SiteMode, readonly string[]>;

// self-hosted and pinned: must match the pyodide package (checked by vite.sandbox.config.ts)
export const PYODIDE_VERSION = "314.0.8";
export const PYODIDE_PATH = `/pyodide/${PYODIDE_VERSION}/`;
export const PYODIDE_FILES = ["pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"] as const;

// the worker script, by its absolute URL on the sandbox site
export const WORKER_PATHS = {
  development: "/runtimes/python.worker.ts",
  production: "/python.worker.js",
} as const satisfies Record<SiteMode, string>;

// The page's CSP also binds the worker, which starts from a blob: URL and so inherits it.
// The sandbox runs with an opaque origin, where 'self' matches nothing: name the origin.
// No report-uri or report-to: a report would carry the blocked URL somewhere.
export function sandboxCsp(mode: SiteMode): string {
  const origin = SANDBOX_ORIGINS[mode];
  // Vite's dev server reloads the page over a WebSocket
  const connect = mode === "development" ? `${origin} ${origin.replace(/^http/, "ws")}` : origin;
  // the local app may embed the deployed sandbox too
  const ancestors = [...APP_ORIGINS[mode], ...(mode === "production" ? APP_ORIGINS.development : [])];
  return [
    "default-src 'none'",
    `script-src ${origin} 'wasm-unsafe-eval'`,
    `connect-src ${connect}`,
    "worker-src blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    `frame-ancestors ${ancestors.join(" ")}`,
  ].join("; ");
}

export const PERMISSIONS_POLICY =
  "camera=(), microphone=(), geolocation=(), usb=(), serial=(), hid=(), payment=(), display-capture=()";

// on every response of the sandbox site, so a worker started any other way is bound too
export function sandboxHeaders(mode: SiteMode): Record<string, string> {
  return {
    "Content-Security-Policy": sandboxCsp(mode),
    "Permissions-Policy": PERMISSIONS_POLICY,
    // requests from an opaque origin are cross-origin; every file here is public anyway
    "Access-Control-Allow-Origin": "*",
    "Cross-Origin-Resource-Policy": "cross-origin",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
  };
}
