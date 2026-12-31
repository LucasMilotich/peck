---
name: peck
description: Reads and answers the code review comments that the user left in Peck, a local review app for uncommitted and unpushed git changes. Use when the user asks to check, address, fix or reply to their review comments, mentions Peck or "my comments" on the current changes, wants to review your changes before a commit, push or pull request, or asks you to review them in Peck.
license: MIT
compatibility: Needs git, a terminal and the peck command (https://github.com/LucasMilotich/peck)
---

# Peck

The user reviews your changes in the Peck app and leaves comments on lines of
code. You read them and reply from the terminal. Everything is local: these are
not GitHub comments, so do not look for them in a pull request.

`peck` and `review` are the same command. If neither exists, tell the user how
to install it (https://github.com/LucasMilotich/peck) instead of working around it.

## Address the comments

1. Go to the worktree you are working in. Each worktree and branch has its own
   comments, so another folder shows other comments, or none.
2. Run `peck comments`. It prints the open ones:

   ```
   [3f9a1c2e] src/api.ts:12-13
   >   const x = load()
   >   return x
   user: handle the error here
   llm: done, added a catch
   user: log it too
   ```

   Under the location are the commented code (`>`) and the conversation. `llm`
   is you or another agent. If the last message is from `llm`, it is waiting for
   the user: skip it unless there is something new to say. This includes threads
   that start with `llm`: they are suggestions of an AI review, and you act on
   them only once the user has replied that they agree.
3. Read all of them before you change anything: one may affect another.
4. For each one, open the file, understand the request and make the change. If
   it is a question, answer it: do not change code only because they asked.
5. Check your changes as the project does (tests, types, linter).
6. Reply to each comment with what you did:

   ```sh
   peck reply 3f9a1c2e "Logged with the request id, in src/api.ts"
   ```

   For several lines, quotes, backticks or `$`, send the text by stdin:

   ```sh
   peck reply 3f9a1c2e - <<'END'
   Moved it to `load()`, because two callers needed it.
   END
   ```
7. Tell the user in a few lines what you changed and what you need them to decide.

## Notes next to the location

- `(outdated)`: that code has changed since the comment. The line is
  approximate. Check whether the comment still applies, and say so in the reply.
- `(old side)`: it is about the code before the changes, often a deleted line.
  The line number is of the old version, not of the current file.
- `(resolved)`: only shown with `--all`. The user has closed it: leave it.

## Rules

- Reply only after the change is made, and say only what is true. If you could
  not do it or check it, say that.
- If you disagree or the request is not clear, reply with the reason or the
  question, and leave the code as it is.
- Only the user resolves comments. There is no command for it: do not look for a
  way around, and do not edit the files in `.git/local-review`.
- Do not commit or push because of a comment, unless the user asks.

## Ask for a review

When the user wants to look at your changes, run `peck` in the worktree. It opens
the app on those changes. Then wait: they will tell you when they have commented.

## Review the changes yourself

When the user asks you to review the changes in Peck, leave your comments next to
the code, where the user will read them:

```sh
peck comment src/api.ts:12 "This throws when the list is empty: check it first"
peck comment src/api.ts:12-15 - < note.txt   # several lines, text by stdin
peck comment --old src/api.ts:8 "This check was lost"   # on a deleted line
```

- The path is relative to the root of the repo, and the file must have changes.
  Line numbers are the ones of the current file, or of the old one with `--old`.
- Run `peck comments --all` first, and do not repeat what is already there.
- Report real problems: what is wrong, when it happens and how to fix it. Skip
  praise and matters of taste.
- Do not fix them in the same step: the user decides which ones matter.

## Other commands

- `peck comments --json`: the same comments with all their data.
- `peck comments --all`: includes the resolved ones.

If a reply fails with a permission error, you may be in a sandbox: it needs to
write to `.git/local-review` of the main repo, which for a linked worktree is
outside its folder. Ask the user for that permission.
