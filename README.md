<p align="center">
  <img src="assets/icon.png" alt="Finline logo: an orca's fin drawn as three graph lanes" width="108" height="108">
</p>

<h1 align="center">Finline (Enhanced Fork)</h1>

<p align="center">
  <strong>VS Code-style Source Control + Git Graph for <a href="https://onorca.dev">Orca</a></strong><br>
  Forked from <a href="https://github.com/dennib/finline">dennib/finline</a> (MIT) with multi-repo discovery, remote indicators, staging/committing, and inline diffs.
</p>

<p align="center">
  基于 <a href="https://github.com/dennib/finline">dennib/finline</a> 增强的 Orca Git 面板插件：自动识别多仓库子目录、展示远端仓库（一眼区分 fork / 官方仓）、VS Code 风格暂存与提交、以及内置彩色 Diff 查看器。
</p>

```sh
orca plugin install Yager-42/finline
```

---

## Preview / 界面预览

<table>
  <tr>
    <td align="center" width="50%">
      <img src="assets/screenshot-scm.png" alt="VS Code-style Changes, Commit Composer and Git Graph" width="340"><br>
      <sub><b>Source Control + Graph</b> — Commit Composer, Amend, Stage/Unstage/Discard &amp; Commit Graph</sub>
    </td>
    <td align="center" width="50%">
      <img src="assets/screenshot-remotes.png" alt="Remotes bar showing origin fork vs upstream and compact clean state" width="340"><br>
      <sub><b>Remotes &amp; Clean View</b> — <code>origin</code> vs <code>upstream</code> at a glance, compact <code>Clean</code> bar</sub>
    </td>
  </tr>
</table>

---

## What Changed vs. Upstream (`dennib/finline` v0.5.1) / 核心增强对比

| Scenario / 场景 | Upstream `dennib/finline` | This Fork (`Yager-42/finline`) |
| --- | --- | --- |
| **Multi-repo parent folder**<br>父目录下挂多个 Git 子仓库 | Fails with `fatal: not a git repository` | **Auto-discovers** nested `.git` repos (up to 2 levels deep), opens the first automatically, and switches via header dropdown (remembered per workspace) |
| **Fork vs. Official remote**<br>分辨远端是 fork 还是官方仓 | Not shown in panel | **Remotes strip** under toolbar (`origin`, `upstream`, … with `owner/repo` slug & active tracking dot) + remote slug shown in repo switcher; click to copy URL, right-click to open in browser |
| **Stage / Unstage / Commit**<br>暂存、撤销与提交 | View-only uncommitted list | **VS Code-style `Changes` panel** above `Commits`: unified Commit Composer (`Ctrl+Enter`, `Amend`, `Stage & Commit`), separate Conflicts / Staged / Unstaged lists, per-file & bulk Stage (`+`), Unstage (`−`), confirmed Discard (`↶`), auto-compacts to `Clean` when empty |
| **Code Diff**<br>代码差异预览 | Not implemented ("Diffs are planned") | **Built-in slide-over Unified Diff viewer** with old/new line numbers, colorized `+`/`-` highlights, and inline Stage/Unstage/Discard buttons — works for Staged, Unstaged, Untracked, and every historical Commit file |

---

## Key Features / 完整功能

### Added in This Fork / 本分支新增
- **Multi-repo workspace discovery (`src/repos.ts`)**
  - Detects regular `.git` directories and `.git` files (worktrees / submodules) up to 2 levels inside local workspace folders while skipping hidden directories and heavy build/vendor folders (`node_modules`, `target`, `dist`, etc.).
  - Enforces strict workspace boundary checks so the panel can never run `git` against arbitrary folders outside Orca's local workspaces.
  - Passes `git -C <subrepo>` automatically when falling back to an interactive Orca terminal for remote credentials.
- **Remotes info bar (`src/graph/scm.ts`, `src/git.ts`)**
  - Parses `git remote -v` (redacting any embedded HTTP credentials), formats concise `owner/repo` labels, and orders `origin`, `upstream`, then alphabetically.
  - Highlights whichever remote the current branch tracks (`status.upstream`).
  - Left-click copies the remote URL; right-click copies URL/slug or opens the repository in your browser.
- **VS Code-style Source Control panel (`src/graph/scm.ts`, `src/actions.ts`)**
  - Collapsible `Changes` and `Commits` sections. When the working tree is clean, `Changes` automatically collapses into a single compact `Clean` row with a quick `Amend` trigger.
  - Unified Commit Composer with per-repo draft persistence, `Ctrl+Enter` / `Cmd+Enter` commit, `Amend` toggle (auto-fills the previous commit message when empty), and automatic `Stage & Commit` when nothing is staged yet.
  - Separated **Conflicts**, **Staged**, and **Unstaged** (tracked + untracked) sections with hover and bulk `+` Stage / `−` Unstage / `↶` Discard (with confirmation dialog).
- **Inline Unified Diff viewer (`src/diff.ts`, `src/graph/diff-view.ts`)**
  - Click any file in `Staged`, `Unstaged`, the graph's `Uncommitted changes` row, or any expanded commit's file tree to inspect its unified diff immediately.
  - Supports untracked new files, binary detection, large-diff truncation protection, `Esc` to close, and live auto-refresh on file save.

### Inherited from Upstream `dennib/finline` / 继承原版能力
- SVG commit graph with colored branch lanes, merge/fork curves, hollow `HEAD` node, and virtual rows for uncommitted changes and stashes.
- Ref badges (`main · origin`, remote-only branches, tags) and searchable branch/tag switcher dropdown.
- Header `Fetch`, `Pull`, `Push`, `Stash` toolbar with ahead/behind/dirty counts.
- Right-click context menus on commits, refs, and stashes: checkout, branch/tag CRUD, merge, rebase, cherry-pick, revert, reset (`soft`/`mixed`/`hard`), stash apply/pop/branch/drop, and conflict continue/abort banner.
- Windows WSL support (`\\wsl.localhost\…` and Orca WSL runtime paths).

---

## Install / 安装方式

Requires **Orca >= 1.4.248** and `git` on your `PATH`.

```sh
orca plugin install Yager-42/finline
```

Orca will display the plugin's requested capabilities and an approval fingerprint; re-run the printed command with `--approve <fingerprint>` to enable it, then open the **Finline** tab in Orca's right sidebar.

> **Tip / 提示**: If you previously installed the catalog version (`dennib.finline`), disable it so the right sidebar doesn't show two Finline tabs:
> ```sh
> orca plugin disable dennib.finline
> ```

---

## Access & Security / 权限说明

This fork uses the **exact same permissions** as upstream `dennib/finline` (no extra capabilities added):

- **`trusted-worker`**: Runs a local Node.js worker that invokes system `git` (`execFile`, no shell) strictly inside Orca's local workspaces (or discovered Git sub-repositories inside them) and watches `.git` / working tree changes. Every write operation is validated through typed `GitAction` allowlists in `src/actions.ts`.
- **`workspace:read`**: Reads the focused workspace and local workspace list to resolve repositories.
- **`agent:read`**: Checks whether an Orca coding agent is currently working before destructive worktree actions.
- **`terminal:send`**: Opens an Orca terminal for remote `fetch`/`pull`/`push` when Git needs interactive credentials.

No telemetry, no external servers, no reading of Orca's internal databases.

---

## Development / 本地开发

There is **no build step** and no `package.json`—Orca transpiles TypeScript sources directly.

```sh
node --test src/*.test.ts          # run all unit & integration tests (Node >= 22.18)
orca plugin validate .             # validate orca-plugin.json manifest
orca plugin dev load .             # load locally as local.finline (hot-reloads on edit)
orca plugin dev watch .            # stream logs and reload on save
```

Key source modules:
- `src/repos.ts` — nested Git repository discovery & workspace boundary checks
- `src/git.ts` — `git` CLI wrapper, remote URL parser, porcelain v2 SCM status, unified diff reader
- `src/diff.ts` — pure unified diff hunk/line parser
- `src/actions.ts` — typed `GitAction` validator & argument builder
- `src/worker.ts` — Orca plugin worker & file watchers
- `src/graph/` — HTML panel (`main.ts`, `scm.ts`, `diff-view.ts`, `actions.ts`, `overlay.ts`, `style.css`)

---

## License & Attribution

[MIT License](LICENSE)

- Original work © 2026 [Denni Bevilacqua](https://github.com/dennib) ([`dennib/finline`](https://github.com/dennib/finline))
- Fork enhancements © 2026 [Yager-42](https://github.com/Yager-42)
