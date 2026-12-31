import { dirname } from "node:path";
import { text } from "node:stream/consumers";
import { parseArgs } from "node:util";
import { addProject, getToken } from "./core/config";
import { makeAnchor } from "./core/anchor";
import { readFile, resolveBaseOrDefault, splitLines } from "./core/diff";
import { GitError } from "./core/git";
import { locateComments, ReviewStore, type LocatedComment } from "./core/reviews";
import { currentWorktree, findRepo, type Worktree } from "./core/worktrees";
import { installApp } from "./desktop/install";
import { electronPath, isStandalone, openWindow, rememberTerminal } from "./desktop/launch";
import { ensureServer, entryPoint, openBrowser, serve, stopServer } from "./server/lifecycle";

export interface Io {
  cwd: string;
  stdin: NodeJS.ReadableStream;
  out(s: string): void;
  err(s: string): void;
}

const HELP = `Peck: review your git changes before you push. "peck" and "review" are the same command.

Usage:
  review                            Open the app on the current project
  review --browser                  Open it in the browser instead of its own window
  review --no-open                  Only start it and print its address
  review install-app                Add the app to your applications (Dock, Launchpad or menu)
  review stop                       Stop the app
  review comments [--json] [--all]  Show the open comments of this branch (--all adds the resolved ones)
  review comment [--old] <file>:<line>[-<end>] <text>
                                    Comment on the changes as an LLM (--old: on the code before them)
  review reply <id> <text>          Reply to a comment ("-" reads the text from stdin)
  review instructions               Print instructions for your LLM (CLAUDE.md, AGENTS.md)
`;

const INSTRUCTIONS = `## Local code review

I leave review comments on the changes of this branch with \`review\`.

- When I ask you to check my comments, run \`review comments\` inside the worktree you are working in.
- Read each comment with its code and fix what is needed. The "outdated" ones point to code that has already changed: check whether they still apply.
- Then reply to each one with \`review reply <id> "<what you did>"\`. For long texts or texts with quotes: \`review reply <id> -\` with the text on stdin.
- If you disagree or did not change it, reply with the reason.
- Threads that start with "llm" are suggestions of an AI review: act on them only if I replied that I agree.
- If I ask you to review the changes, leave each comment with \`review comment <file>:<line> "<text>"\`.
- Do not mark anything as resolved or edit the review files: I do that.
`;

export async function main(argv: string[], io: Io): Promise<number> {
  try {
    const [command, ...args] = argv;
    if (command === undefined || command === "--no-open" || command === "--browser") {
      await openApp(argv, io);
      return 0;
    }
    switch (command) {
      case "stop":
        io.out((await stopServer()) ? "App stopped.\n" : "It was not open.\n");
        return 0;
      case "install-app":
        if (isStandalone()) throw new Error("It is already an app: to keep it, move it to Applications.");
        await rememberTerminal();
        io.out(`App added: ${await installApp(electronPath(), dirname(await entryPoint()))}\n`);
        return 0;
      case "__serve":
        await serve();
        return 0;
      case "comments":
        await comments(args, io);
        return 0;
      case "comment":
        await comment(args, io);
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
        throw new Error(`Unknown command "${command}".\n\n${HELP}`);
    }
  } catch (e) {
    io.err(`${(e as Error).message.trimEnd()}\n`);
    return 1;
  }
}

async function openApp(args: string[], io: Io): Promise<void> {
  const { values } = parseArgs({ args, options: { "no-open": { type: "boolean" }, browser: { type: "boolean" } } });
  const params = new URLSearchParams({ token: await getToken() });
  const worktree = await addCurrentProject(io.cwd);
  if (worktree) params.set("wt", worktree.id);
  const { port } = await ensureServer();
  const url = `http://127.0.0.1:${port}/#${params}`;
  if (!values["no-open"] && !values.browser) {
    await rememberTerminal();
    if (await openWindow(io.cwd, await entryPoint())) return io.out("Peck is open in its own window.\n");
    io.out("The window could not open here: using the browser.\n");
  }
  io.out(`Peck is open at ${url}\n`);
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
  else io.out(values.all ? "No comments.\n" : "No open comments.\n");
}

function formatComment(c: LocatedComment): string {
  const start = c.startLine ?? c.anchor.startLine;
  const end = c.endLine ?? c.anchor.endLine;
  const notes = [c.anchor.side === "old" && "old side", c.outdated && "outdated", c.status === "resolved" && "resolved"];
  const lines = [
    `[${c.id}] ${c.path}:${start === end ? start : `${start}-${end}`}${notes.filter(Boolean).map((n) => ` (${n})`).join("")}`,
    ...c.anchor.code.map((line) => `> ${line}`),
    ...c.messages.map((m) => `${m.author === "user" ? "user" : "llm"}: ${m.body.replaceAll("\n", "\n  ")}`),
  ];
  return lines.join("\n") + "\n";
}

const textOf = (words: string[], io: Io) => (words.length === 1 && words[0] === "-" ? text(io.stdin) : words.join(" "));

/** Parsed by hand, like the reply. */
async function comment(args: string[], io: Io): Promise<void> {
  const old = args[0] === "--old";
  const [place = "", ...words] = old ? args.slice(1) : args;
  const match = place.match(/^(.+):(\d+)(?:-(\d+))?$/);
  if (!match || words.length === 0) throw new Error("Usage: review comment [--old] <file>:<line>[-<end>] <text>");
  const [, path, start, end = start] = match;
  const { repo, worktree } = await currentWorktree(io.cwd);
  const store = new ReviewStore(repo, worktree);
  const { base } = await resolveBaseOrDefault(worktree, (await store.load()).base);
  const { oldText, newText } = await readFile(worktree, base, path!);
  const anchor = makeAnchor(path!, old ? "old" : "new", Number(start), Number(end), splitLines((old ? oldText : newText) ?? ""));
  const [added] = await store.addLlmComments([{ anchor, body: await textOf(words, io) }]);
  io.out(`Comment saved as [${added!.id}].\n`);
}

/** Parsed by hand so that the text may start with a dash. */
async function reply([id, ...rest]: string[], io: Io): Promise<void> {
  if (!id || rest.length === 0) throw new Error("Usage: review reply <id> <text>");
  const body = await textOf(rest, io);
  const { repo, worktree } = await currentWorktree(io.cwd);
  const comment = await new ReviewStore(repo, worktree).reply(id, "llm", body);
  io.out(`Reply saved on [${comment.id}].\n`);
}
