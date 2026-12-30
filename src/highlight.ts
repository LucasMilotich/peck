import { basename } from "node:path";
import { bundledLanguages, codeToTokensWithThemes, type BundledLanguage } from "shiki";
import { splitLines } from "./core/diff";

/** Text plus its color in the light and dark themes. An empty color inherits the default. */
export type Token = [text: string, light: string, dark: string];

const MAX_LINES = 10_000;

const EXTENSIONS: Record<string, BundledLanguage> = {
  h: "c", hpp: "cpp", hh: "cpp", cc: "cpp", cxx: "cpp", htm: "html", svg: "xml", plist: "xml", xsd: "xml",
  gradle: "groovy", pl: "perl", pm: "perl", ex: "elixir", exs: "elixir", m: "objective-c", mm: "objective-cpp",
  pyi: "python", env: "dotenv", conf: "ini", patch: "diff", sol: "solidity", el: "emacs-lisp", webmanifest: "json",
};
const NAMES: Record<string, BundledLanguage> = {
  dockerfile: "docker", containerfile: "docker", makefile: "make", gemfile: "ruby", rakefile: "ruby", podfile: "ruby",
  "cmakelists.txt": "cmake", "tsconfig.json": "jsonc", ".env": "dotenv", ".bashrc": "bash", ".zshrc": "bash",
  ".gitconfig": "ini", ".editorconfig": "ini", ".npmrc": "ini",
};

function languageOf(path: string): BundledLanguage | null {
  const name = basename(path).toLowerCase();
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  const byName = NAMES[name] ?? (name.startsWith("dockerfile.") ? "docker" : name.startsWith(".env.") ? "dotenv" : undefined);
  return byName ?? EXTENSIONS[ext] ?? (Object.hasOwn(bundledLanguages, ext) ? (ext as BundledLanguage) : null);
}

export async function highlight(path: string, text: string): Promise<Token[][]> {
  const lines = splitLines(text);
  const plain = () => lines.map((line): Token[] => [[line, "", ""]]);
  const lang = languageOf(path);
  if (!lang || lines.length === 0 || lines.length > MAX_LINES) return plain();
  const themed = await codeToTokensWithThemes(lines.join("\n"), {
    lang,
    themes: { light: "github-light", dark: "github-dark" },
    tokenizeMaxLineLength: 2_000,
  });
  const result = themed.map((line) =>
    line.map((t): Token => [t.content, t.variants.light?.color ?? "", t.variants.dark?.color ?? ""]),
  );
  // Lone carriage returns split lines differently: line numbers matter more than colors.
  const faithful = result.length === lines.length && result.every((line, i) => line.map((t) => t[0]).join("") === lines[i]);
  return faithful ? result : plain();
}
