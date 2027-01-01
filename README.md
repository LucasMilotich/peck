<img src="assets/icon.svg" alt="" width="96">

# Peck

Code review of your git changes, on your machine, before you push. See the diff
of all your projects and worktrees, leave comments, and let your LLM read them,
fix the code and reply from the terminal. You can also ask an AI for a review: its
comments show up next to yours.

Peck has no server and no account. Your code only leaves your machine if you ask
an AI for a review, through the tool you already use.

![Peck in use: commenting on a line, two AIs reviewing the changes, and the coding LLM replying with the fix](assets/demo.gif)

## Install

You need git 2.36 or later.

### Mac app

Download [Peck.dmg](https://github.com/LucasMilotich/peck/releases/latest/download/Peck.dmg)
(about 100 MB, for Macs with Apple silicon), open it, and drag Peck to Applications.

It is not signed with an Apple account, so the first time macOS does not open it. Close
that warning, go to **System Settings → Privacy & Security**, and press **Open Anyway**.

To use the `peck` and `review` commands, which your LLM needs, choose **Peck → Install the
Terminal Command…** in the menu bar. To update, download it again.

### With npm

For macOS and Linux, with Node 22 or later:

```sh
npm install -g https://github.com/LucasMilotich/peck/releases/latest/download/peck.tgz
```

This makes the `peck` command available (`review` works too). To update, run it
again. To remove it: `npm uninstall -g local-review`. Every version is in the
[releases](https://github.com/LucasMilotich/peck/releases).

## Use

```sh
cd ~/code/my-api   # any folder of a repo or worktree
review
```

The app opens in its own window on that worktree, and the project is added. The
first time, the npm version downloads the window (Electron, about 100 MB). Use
`review --browser` if you prefer the browser.

The other worktrees of the repo show up by themselves. To add another repo, "Add
project" opens the folder picker of your system (on Linux it uses zenity or
kdialog).

The **+** next to each project opens any branch, even without a worktree (you see
its commits, and your folders are not touched), or creates a worktree for an
existing or new branch. Drag the edges of the panels to change their width;
double click resets it, and « minimizes the panel. **Terminal** opens your own
terminal in the folder of the worktree. Closing the window stops the app.

- **What is compared:** everything you have not pushed, even if you have not
  committed it. If the branch is not on the remote, it is compared against the
  point where it left the main one. You can pick another base at the top.
- **Comment:** click a line number. For several lines, drag or use shift+click.
  Cmd/Ctrl+Enter saves.
- **Search:** the left panel filters projects, branches and worktrees. The file
  list filters by name or path, and Enter goes to the first match.
- **Read:** marks a file as reviewed and collapses it. If the file changes later,
  the mark goes away and the app tells you.
- **Overview:** every comment of the branch. If the code you commented on
  changed, the comment leaves the diff and stays there with the original code.
  You can show only what one person or AI wrote.

### Add it to your applications (npm)

```sh
review install-app
```

On macOS this creates `~/Applications/Peck.app`, to open from the Dock,
Launchpad or Spotlight. On Linux it adds an entry to the applications menu. It
runs the installed package, so updating the package updates the app. To remove
it, delete that file.

## Ask an AI for a review

**AI review** opens a panel, at the right or at the bottom, with your reviewers.
Each one is a tool and a model. Select one or more, tell them what to focus on if
you want, and they review your changes at the same time, each with your own
account. They can read the project, but not edit it. Meanwhile you can keep
working; closing the window stops them.

The first time, there is a reviewer for each tool you have installed. **Add
reviewer** adds more, for example several models of OpenCode. Under each selected
reviewer you can see and choose its agent and skills, and they are remembered:

| Tool | Agent | Skills |
|---|---|---|
| Claude Code | yes | yes |
| OpenCode | yes | yes |
| Codex | no | yes |
| Gemini CLI | no | you can see yours, but it decides which ones to use |
| Local server (Ollama, LM Studio…) | the ones of Claude Code | the ones of Claude Code |

- Agents bring their instructions and model. What they can do is up to Peck: their
  own permissions, hooks and MCP servers are not used.
- A local server gets their instructions as text, with your changes: they take room in
  the context of the model, which cannot use tools or open the other files of a skill.
- The ones of your Claude Code plugins are listed too, as `plugin:name`, if the plugin is
  installed. Peck only uses the ones you choose: the plugin itself stays off.
- The ones that come with the project start unselected, because the branch you are
  reviewing may have changed them. Read them with **View** before using them.
- A local server has to be compatible with OpenAI. If Ollama or LM Studio are on, Peck
  finds them and lists their models; for any other, write its address. It only sees the changes. To let
  a local model read the rest of the project, use it through OpenCode.
- When the changes do not fit in the context of a local model, Peck reviews them in
  parts. It takes longer, and the model does not see the other parts.
- If your session of Claude Code or Codex has expired, **Sign in** opens their page in your
  browser, and the review goes on when you finish.
- Your code goes to the provider of each reviewer that you select.

Its comments appear in the diff like yours, with the name of the reviewer. In each one:

- **Ask to fix** tells the LLM that writes your code that you agree. It fixes it the
  next time you ask it to check your comments. Until then, it leaves it alone.
- **Reply** to discuss it, or **Resolve** or **Delete** if it is not worth it.

Any other LLM can leave comments too, with `peck comment src/api.ts:12 "text"`.

## Connect your LLM

Any LLM that can use the terminal works. Install the [skill](skills/peck/SKILL.md),
which teaches it to read your comments, fix the code and reply:

```sh
npx skills add LucasMilotich/peck -g   # asks which agents to add it to
```

It uses the open `SKILL.md` format, so it works in Claude Code, Codex, Cursor,
Gemini CLI, Copilot and others. You can also copy the `skills/peck` folder to the
skills folder of your agent (`~/.claude/skills/` in Claude Code). If yours does
not support skills, add the short instructions to your repo:

```sh
peck instructions >> AGENTS.md   # or CLAUDE.md
```

Then ask it: "check my review comments". The commands it uses:

```sh
review comments [--json] [--all]
review reply <id> "moved it to api.ts"
echo "long text" | review reply <id> -
```

Each worktree only sees the comments of its branch. Resolving is up to you: there
is no command for it. If your agent runs in a sandbox, it needs permission to
write to `.git/local-review` in the main repo.

## Where everything is stored

| What | Where |
|---|---|
| Comments, replies, drafts, read files and chosen base | `.git/local-review/` in the repo (never committed) |
| Projects and preferences | `~/.config/local-review/` |

Known limits: if you rename a branch, its comments stay under the old name; and
if you delete the repo, they are deleted with it.

## Development

```sh
git clone https://github.com/LucasMilotich/peck.git && cd peck
npm install         # also builds the app; npm install -g . makes this copy the peck command
npm test            # uses temporary repos and Chromium (npx playwright install chromium)
npm run typecheck
```

## License

[MIT](LICENSE)
