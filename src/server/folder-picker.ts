import { execFile } from "node:child_process";
import { homedir } from "node:os";

export type PickedFolder = { status: "picked"; path: string } | { status: "cancelled" } | { status: "unavailable" };

const TITLE = "Elegí la carpeta del repo";
let current: Promise<PickedFolder> | null = null;

/**
 * Shows the folder dialog of the system. The server does it because a web page
 * never gets to know the real path of a folder. While one is open, asking again waits for it.
 */
export function pickFolder(platform: NodeJS.Platform = process.platform): Promise<PickedFolder> {
  current ??= show(platform).finally(() => {
    current = null;
  });
  return current;
}

async function show(platform: NodeJS.Platform): Promise<PickedFolder> {
  if (platform === "darwin") {
    // "activate" brings the dialog in front of the browser.
    const result = await run("osascript", ["-e", "activate", "-e", `POSIX path of (choose folder with prompt "${TITLE}")`]);
    return toPicked(result, (r) => r.stderr.includes("(-128)"));
  }
  if (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return { status: "unavailable" };
  let result = await run("zenity", ["--file-selection", "--directory", `--title=${TITLE}`]);
  if (result.code === "ENOENT") result = await run("kdialog", ["--title", TITLE, "--getexistingdirectory", homedir()]);
  return toPicked(result, (r) => r.code === 1);
}

interface Result {
  code: number | string;
  stdout: string;
  stderr: string;
}

function toPicked(result: Result, isCancelled: (r: Result) => boolean): PickedFolder {
  const path = result.stdout.replace(/\n$/, "").replace(/(?<=.)\/$/, "");
  if (result.code === 0 && path) return { status: "picked", path };
  return { status: isCancelled(result) ? "cancelled" : "unavailable" };
}

function run(command: string, args: string[]): Promise<Result> {
  return new Promise((resolve) => {
    execFile(command, args, (error, stdout, stderr) => resolve({ code: error ? (error.code ?? "KILLED") : 0, stdout, stderr }));
  });
}
