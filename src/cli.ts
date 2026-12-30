import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { addProject, getToken } from "./core/config";
import { resolveBaseOrDefault } from "./core/diff";
import { GitError } from "./core/git";
import { locateComments, ReviewStore, type LocatedComment } from "./core/reviews";
import { currentWorktree, findRepo, type Worktree } from "./core/worktrees";
import { ensureServer, openBrowser, serve, stopServer } from "./server/lifecycle";

export interface Io {
  cwd: string;
  stdin: NodeJS.ReadableStream;
  out(s: string): void;
  err(s: string): void;
}

const HELP = `Uso:
  review [--no-open]                Abre la app en el navegador (--no-open solo imprime la dirección)
  review stop                       Apaga la app
  review comments [--json] [--all]  Muestra los comentarios abiertos de esta rama (--all suma los resueltos)
  review reply <id> <texto>         Responde un comentario ("-" lee el texto de stdin)
  review instructions               Imprime instrucciones para tu LLM (CLAUDE.md, AGENTS.md)
`;

const INSTRUCTIONS = `## Code review local

Dejo comentarios de review sobre los cambios de esta rama con \`review\`.

- Cuando te pida revisar mis comentarios, corré \`review comments\` dentro del worktree en el que estás trabajando.
- Leé cada comentario con su código y corregí lo que haga falta. Los "desactualizado" apuntan a código que ya cambió: fijate si todavía aplican.
- Después respondé cada uno con \`review reply <id> "<qué hiciste>"\`. Para textos largos o con comillas: \`review reply <id> -\` y el texto por stdin.
- Si no estás de acuerdo o no lo cambiaste, respondé por qué.
- No marques nada como resuelto ni edites los archivos de la review: eso lo hago yo.
`;

export async function main(argv: string[], io: Io): Promise<number> {
  try {
    const [command, ...args] = argv;
    if (command === undefined || command === "--no-open") {
      await openApp(argv, io);
      return 0;
    }
    switch (command) {
      case "stop":
        io.out((await stopServer()) ? "App apagada.\n" : "No estaba abierta.\n");
        return 0;
      case "__serve":
        await serve();
        return 0;
      case "comments":
        await comments(args, io);
        return 0;
      case "reply":
        await reply(args, io);
        return 0;
      case "instructions":
        io.out(INSTRUCTIONS);
        return 0;
      case "help":
      case "--help":
      case "-h":
        io.out(HELP);
        return 0;
      default:
        throw new Error(`No conozco el comando "${command}".\n\n${HELP}`);
    }
  } catch (e) {
    io.err(`${(e as Error).message.trimEnd()}\n`);
    return 1;
  }
}

async function openApp(args: string[], io: Io): Promise<void> {
  const { values } = parseArgs({ args, options: { "no-open": { type: "boolean" } } });
  const params = new URLSearchParams({ token: await getToken() });
  const worktree = await addCurrentProject(io.cwd);
  if (worktree) params.set("wt", worktree.id);
  const { port } = await ensureServer();
  const url = `http://127.0.0.1:${port}/#${params}`;
  io.out(`Review abierta en ${url}\n`);
  if (!values["no-open"]) openBrowser(url);
}

/** Null when the folder is not in a repo, or is a bare repo without files of its own. */
async function addCurrentProject(cwd: string): Promise<Worktree | null> {
  try {
    await findRepo(cwd);
  } catch (e) {
    if (e instanceof GitError && /not a git repository/.test(e.stderr)) return null;
    throw e;
  }
  await addProject(cwd);
  return currentWorktree(cwd).then((c) => c.worktree, () => null);
}

async function comments(args: string[], io: Io): Promise<void> {
  const { values } = parseArgs({ args, options: { json: { type: "boolean" }, all: { type: "boolean" } } });
  const { repo, worktree } = await currentWorktree(io.cwd);
  const review = await new ReviewStore(repo, worktree).load();
  const wanted = review.comments.filter((c) => values.all || c.status === "open");
  const located = wanted.length ? await locateComments(worktree, (await resolveBaseOrDefault(worktree, review.base)).base, wanted) : [];
  if (values.json) io.out(JSON.stringify({ worktree: worktree.path, branch: worktree.branch, comments: located }, null, 2) + "\n");
  else if (located.length) io.out(located.map(formatComment).join("\n"));
  else io.out(values.all ? "No hay comentarios.\n" : "No hay comentarios abiertos.\n");
}

function formatComment(c: LocatedComment): string {
  const start = c.startLine ?? c.anchor.startLine;
  const end = c.endLine ?? c.anchor.endLine;
  const notes = [c.anchor.side === "old" && "lado viejo", c.outdated && "desactualizado", c.status === "resolved" && "resuelto"];
  const lines = [
    `[${c.id}] ${c.path}:${start === end ? start : `${start}-${end}`}${notes.filter(Boolean).map((n) => ` (${n})`).join("")}`,
    ...c.anchor.code.map((line) => `> ${line}`),
    ...c.messages.map((m) => `${m.author === "user" ? "usuario" : "llm"}: ${m.body.replaceAll("\n", "\n  ")}`),
  ];
  return lines.join("\n") + "\n";
}

/** Parsed by hand so that the text may start with a dash. */
async function reply([id, ...rest]: string[], io: Io): Promise<void> {
  if (!id || rest.length === 0) throw new Error("Uso: review reply <id> <texto>");
  const body = rest.length === 1 && rest[0] === "-" ? await text(io.stdin) : rest.join(" ");
  const { repo, worktree } = await currentWorktree(io.cwd);
  const comment = await new ReviewStore(repo, worktree).reply(id, "llm", body);
  io.out(`Respuesta guardada en [${comment.id}].\n`);
}
