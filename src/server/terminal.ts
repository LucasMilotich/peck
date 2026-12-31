import { execFile, spawn } from "node:child_process";

/** Mac apps that open a folder given to `open -a`, by the name they give themselves in TERM_PROGRAM. */
const MAC_APPS: Record<string, string> = { "iTerm.app": "iTerm", ghostty: "Ghostty", WarpTerminal: "Warp" };
const LINUX_PROGRAMS = ["x-terminal-emulator", "gnome-terminal", "konsole", "xfce4-terminal", "ghostty", "kitty", "alacritty", "foot", "xterm"];

/** Opens the user's own terminal in a folder. On macOS, the one that `review` was run from if possible. */
export async function openTerminal(folder: string, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform === "darwin") {
    const own = MAC_APPS[process.env.TERM_PROGRAM ?? ""];
    for (const app of own ? [own, "Terminal"] : ["Terminal"]) if (await finishes("open", ["-a", app, folder])) return;
  } else if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) {
    const own = process.env.TERMINAL;
    for (const program of own ? [own, ...LINUX_PROGRAMS] : LINUX_PROGRAMS) if (await starts(program, folder)) return;
  }
  throw new Error("We could not open a terminal on this computer.");
}

function finishes(command: string, args: string[]): Promise<boolean> {
  return new Promise((resolve) => execFile(command, args, (error) => resolve(!error)));
}

/** The terminal keeps running on its own, even after the app stops. */
function starts(command: string, cwd: string): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(command, [], { cwd, detached: true, stdio: "ignore" });
    child.once("error", () => resolve(false));
    child.once("spawn", () => {
      child.unref();
      resolve(true);
    });
  });
}
