// The unit tests are type-checked with the app (tsconfig.app.json), which leaves out Node's types so
// they can't leak into browser code. These are the only Node APIs the unit tests use.
declare module "node:fs" {
  export function readFileSync(path: URL | string, encoding: "utf8"): string;
}

declare module "node:url" {
  export function fileURLToPath(url: URL | string): string;
}
