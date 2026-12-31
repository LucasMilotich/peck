import { execFile } from "node:child_process";
import { chmod, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { APP_NAME, electronPath } from "./launch";
import { makeStandaloneApp } from "./standalone";

/** Run with `npm run dmg`, on a Mac: leaves release/Peck.dmg, for the kind of processor of this Mac. */
const run = promisify(execFile);
const { version } = JSON.parse(await readFile("package.json", "utf8")) as { version: string };
const disk = await mkdtemp(join(tmpdir(), "peck-dmg-"));
try {
  await chmod(disk, 0o755); // it is also the folder that the others will see
  await makeStandaloneApp(electronPath(), "dist/ui", join(disk, `${APP_NAME}.app`), version);
  await symlink("/Applications", join(disk, "Applications"));
  await run("hdiutil", ["create", "-volname", APP_NAME, "-srcfolder", disk, "-format", "ULMO", "-ov", `release/${APP_NAME}.dmg`]);
} finally {
  await rm(disk, { recursive: true, force: true });
}
