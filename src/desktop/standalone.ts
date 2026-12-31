import { build, type BuildOptions } from "esbuild";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { makeMacApp } from "./install";

/** Makes an app that has everything inside, for those who do not have Node. `ui` has the built interface. */
export async function makeStandaloneApp(electron: string, ui: string, app: string, version: string): Promise<void> {
  await makeMacApp(electron, "assets/icon.icns", app, async (code, resources) => {
    const common: BuildOptions = { bundle: true, platform: "node", target: "node24", outdir: code, logLevel: "error" };
    await mkdir(code, { recursive: true });
    await writeFile(join(code, "package.json"), JSON.stringify({ name: "local-review", version, type: "module", main: "desktop.cjs" }));
    await build({
      // In pieces, so that it only loads the languages that it needs to color.
      ...common, entryPoints: { cli: "src/bin.ts" }, format: "esm", splitting: true, chunkNames: "chunks/[name]-[hash]",
      banner: { js: "import { createRequire as requireFrom } from 'node:module'; const require = requireFrom(import.meta.url);" },
    });
    await build({
      ...common, entryPoints: { desktop: "src/desktop/main.ts" }, format: "cjs", outExtension: { ".js": ".cjs" }, external: ["electron"],
      logOverride: { "empty-import-meta": "silent" },
    });
    await cp(ui, join(code, "ui"), { recursive: true });
    await cp("assets/icon.png", join(code, "icon.png"));
    for (const license of ["LICENSE", "LICENSES.chromium.html"]) await cp(join(dirname(electron), "../../..", license), join(resources, license));
    await cp("LICENSE", join(code, "LICENSE"));
  }, version);
}
