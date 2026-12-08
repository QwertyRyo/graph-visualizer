// Bundles each service, with the shared code from src/, into one file: services/<name>/dist/index.cjs.
// Usage: node services/build.mjs [judge-api] [judge-worker]   (both when none is named)
import { build } from "esbuild";

const SERVICES = ["judge-api", "judge-worker"];
const requested = process.argv.slice(2);
const unknown = requested.filter((name) => !SERVICES.includes(name));
if (unknown.length > 0) {
  console.error(`Unknown service: ${unknown.join(", ")}. Choose from ${SERVICES.join(", ")}.`);
  process.exit(1);
}

for (const service of requested.length > 0 ? requested : SERVICES) {
  await build({
    entryPoints: [`services/${service}/src/main.ts`],
    outfile: `services/${service}/dist/index.cjs`,
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    sourcemap: "inline",
    // pg's optional native driver, never used
    external: ["pg-native"],
    logLevel: "info",
  });
}
