import { spawn } from "node:child_process";

/** A display to open windows on: the current one, or a virtual one. */
export async function startScreen(): Promise<{ display: string; stop(): void }> {
  if (process.platform !== "linux" || process.env.DISPLAY) return { display: process.env.DISPLAY ?? "", stop() {} };
  const xvfb = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1400x900x24", "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "ignore", "pipe"] });
  const number = await new Promise<string>((resolve, reject) => {
    xvfb.once("error", reject);
    xvfb.stdio[3]!.once("data", (data) => resolve(String(data).trim()));
  });
  return { display: `:${number}`, stop: () => void xvfb.kill() };
}
