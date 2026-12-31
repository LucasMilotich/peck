import { createHash } from "node:crypto";
import { basename } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { bundledLanguages, codeToTokens, type BundledLanguage, type GrammarState } from "shiki";
import { splitLines } from "./core/diff";

/** Text plus its color in the light and dark themes. An empty color inherits the default. */
export type Token = [text: string, light: string, dark: string];

const MAX_LINES = 10_000;
/** Highlighting is synchronous: between chunks, the server attends other requests. */
const CHUNK_LINES = 100;
const CACHE_SIZE = 200;
const cache = new Map<string, Token[][]>();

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
  const key = createHash("sha256").update(`${lang}\0${text}`).digest("hex");
  const cached = cache.get(key);
  if (cached) return cached;

  const result: Token[][] = [];
  let grammarState: GrammarState | undefined;
  for (let i = 0; i < lines.length; i += CHUNK_LINES) {
    const chunk = await codeToTokens(lines.slice(i, i + CHUNK_LINES).join("\n"), {
      lang,
      themes: { light: "github-light", dark: "github-dark" },
      defaultColor: false,
      tokenizeMaxLineLength: 2_000,
      grammarState,
    });
    grammarState = chunk.grammarState;
    for (const line of chunk.tokens)
      result.push(line.map((t): Token => [t.content, colorOf(t.htmlStyle, "--shiki-light"), colorOf(t.htmlStyle, "--shiki-dark")]));
    await nextTurn();
  }
  // Lone carriage returns split lines differently: line numbers matter more than colors.
  const faithful = result.length === lines.length && result.every((line, i) => line.map((t) => t[0]).join("") === lines[i]);
  const tokens = faithful ? result : plain();
  cache.set(key, tokens);
  if (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return tokens;
}

const colorOf = (style: string | Record<string, string> | undefined, name: string) => (typeof style === "object" ? (style[name] ?? "") : "");
