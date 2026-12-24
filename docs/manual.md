<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../public/logo-dark.svg">
    <img src="../public/logo-light.svg" alt="Conflab" width="194">
  </picture>
</p>

# The Conflab manual

The short version is the [README](../README.md).

## Contents

- [1. What Conflab is](#1-what-conflab-is)
- [2. What each person needs](#2-what-each-person-needs)
  - [Signing in](#signing-in)
  - [Paying with an API account](#paying-with-an-api-account)
  - [Using ChatGPT](#using-chatgpt)
- [3. Install Conflab](#3-install-conflab)
  - [The normal way](#the-normal-way)
  - [Without installing: clone it and run it with node](#without-installing-clone-it-and-run-it-with-node)
  - [Windows](#windows)
- [4. Start it](#4-start-it)
  - [Keeping the page safe](#keeping-the-page-safe)
  - [Using Conflab to work on Conflab itself](#using-conflab-to-work-on-conflab-itself)
- [5. Using it](#5-using-it)
  - [Start a session](#start-a-session)
  - [Invite someone](#invite-someone)
  - [Join a friend](#join-a-friend)
  - [The other person joins](#the-other-person-joins)
  - [Prompt Claude](#prompt-claude)
  - [Review local changes](#review-local-changes)
  - [Decisions](#decisions)
  - [Pass control](#pass-control)
  - [Suggest something](#suggest-something)
  - [Ask someone to check](#ask-someone-to-check)
  - [Request control](#request-control)
  - [Take control](#take-control)
  - [While you were away](#while-you-were-away)
  - [Set aside](#set-aside)
  - [The Project screen](#the-project-screen)
  - [Other things on the page](#other-things-on-the-page)
- [6. What is shared, and what never is](#6-what-is-shared-and-what-never-is)
  - [Public projects](#public-projects)
- [7. What Claude may do](#7-what-claude-may-do)
  - [Changing your own list](#changing-your-own-list)
- [8. When something goes wrong](#8-when-something-goes-wrong)
- [9. Bringing a session's work into the main version](#9-bringing-a-sessions-work-into-the-main-version)
- [10. Known limits and what has not been tested](#10-known-limits-and-what-has-not-been-tested)
- [11. For developers](#11-for-developers)
- [12. The desktop app](#12-the-desktop-app)
  - [Install it on Windows](#install-it-on-windows)
  - [Install it on a Mac](#install-it-on-a-mac)
  - [Build it on a Mac](#build-it-on-a-mac)
  - [Build it yourself on Windows](#build-it-yourself-on-windows)
  - [Use it](#use-it)
  - [Alerts](#alerts)
  - [Updates](#updates)
  - [For developers](#for-developers)
  - [Left to try by hand on a Mac](#left-to-try-by-hand-on-a-mac)

## 1. What Conflab is

Conflab lets two or three people build one project together, each on their own computer with their own Claude or ChatGPT account.
Everyone sees one shared conversation in a page in their browser.
Only one person at a time can prompt the AI: they can pass control on, and anyone else can ask for it.
When control changes hands, the next person has the same code and the same conversation.

Conflab does not replace branches or pull requests. It works one level below them.
Git helps people work apart and join their work up later. In Conflab you build up one branch together, each with your own AI.
When the work is ready, that branch goes through a pull request like any other (section 9).

Conflab is an independent project. It is not made or endorsed by OpenAI or Anthropic.

What Conflab does **not** do:

- You do not see the other person type, and you do not see the AI's reply word by word. You see a prompt when it is sent, a preview of the AI's notes and steps while it works, and the reply when it is finished, within a few seconds.
- There is no Conflab server. Each person starts Conflab with one command, or uses the desktop app: there is one to download for Windows and for a Mac with an Apple chip (see section 12).
- It is made for two or three people, not more.
- You cannot pass control by typing `@name`. Use the button.
- You cannot end or merge a session from inside Conflab. **Open for review** takes you to GitHub, where you do that with a pull request (see section 9).
- The AI's own conversation is not passed between accounts. The next person's AI starts fresh and is given the shared conversation and the current code.

## 2. What each person needs

1. **Node.js 20 or later.** Check: `node -v`
2. **git 2.29 or later.** Check: `git --version`
   Watching someone else's turn while it runs (section 5) needs git 2.31 or later. With an older git it is simply off on your computer: the others do not see your turn while it runs, and you do not see theirs. Everything else works as usual.
3. **Claude or ChatGPT.** Each person chooses their own:
   - **Claude:** Claude Code, the native install, signed in with a Claude Pro or Max subscription, or with an API account from Anthropic. Install it from <https://code.claude.com/docs/en/setup>. Check: `claude --version`
   - **ChatGPT:** the [ChatGPT app](https://chatgpt.com/download) with a paid ChatGPT plan, and the Conflab app (section 12). The `conflab` command in a terminal has no ChatGPT. On Windows it is being tried out ("ChatGPT on Windows", below).
4. **Access to the shared GitHub project.** You must be able to `git push` to it from your own copy.

To check this computer, run `conflab --check` (section 4), or look at the first window of the desktop app (section 12).

### Signing in

There is no Conflab account and no Conflab sign-in.

- **git** uses the GitHub credentials you already have. If `git push` works in the project, Conflab works too.
- **Claude** uses your own Claude Code login. Do this once:
  1. Open a terminal.
  2. Run `claude`.
  3. Type `/login` and sign in with your Claude subscription (Pro or Max). To pay with an API account instead, see below.
- **ChatGPT** is signed in from the Conflab app (see "Using ChatGPT" below).

With Claude, Conflab uses your subscription unless you choose otherwise. With **My Claude subscription** chosen:

- It removes API key settings (such as `ANTHROPIC_API_KEY`) before it starts Claude. It does this whatever you choose.
- It stops a run at once if Claude Code says it is using an API key.

Conflab checks `claude auth status` before a run. If that check passed less than five minutes ago, it is not made again, so most prompts start sooner. It is made again when you come back to the page, so a sign-in you changed in a terminal is noticed: at once, or as soon as Claude has finished your prompt and the last check is ten seconds old. A prompt you send before that waits for a new check. The box then says "Checking your Claude sign-in…", and **Stop** puts the prompt back in the box. With a subscription chosen, an API key is still caught at Claude's first line on every run, and that run is ended at once. An API account signed in without a key is caught only by `claude auth status`: one that you change to in a terminal and never leave the page for can go unnoticed for up to five minutes.

The bottom of the list on the left of the page shows how you are signed in. It says **Subscription active** or **API account in use**, or it says plainly what is wrong (see section 8). Only you see this line.

### Paying with an API account

**With an API account, every prompt costs money.** Anthropic charges the account Claude Code is signed in to on your computer.

1. Open a terminal, run `claude auth login --console`, and sign in.
2. In the page, under **How Claude is paid for** (at the bottom of the sidebar, or under **Account** in a narrow window), choose **My API account**, then **Use my API account**. The choice is kept on your computer only, for this project.

- Conflab has no field for a key, and does not use one set in `ANTHROPIC_API_KEY`: code in the project that Claude runs, such as `npm test`, could print it. Sign in with the command above instead. The same goes for an `ANTHROPIC_API_KEY` in the `env` part of your Claude Code settings: Conflab stops and asks you to remove it. An `apiKeyHelper` you have set up in your own Claude Code settings works. Environment variables for other providers are removed too.
- The others in a session are not told how you pay or sign in. When Claude Code ends with an error, the shared chat only says "Claude could not run on this computer." or "Claude reached a usage limit on this computer." What Claude Code itself said, such as when a limit resets, is on your own page.
- Your own replies end with a line such as "about $0.12" when the cost is known. It is Claude Code's estimate, not a bill. Only you see it: it stays on your computer.
- Conflab has no spending limit. **Set a spending limit in the Console**, under the choice, opens Anthropic's page for it.
- You cannot change the choice while Claude is working on your prompt.
- If Claude Code is signed in the other way, the prompt does not start, and the page offers the other choice as a button.

### Using ChatGPT

In the Conflab app, choose **ChatGPT** under **Your AI** (at the bottom of the sidebar, or under **Account** in a narrow window), then **Continue with ChatGPT**. Your browser opens OpenAI's sign-in. Your prompts use your ChatGPT plan.

The choice is yours alone, for this project on this computer, and you can change it between prompts. One person can use Claude and another ChatGPT in the same session: each reply says whose AI wrote it. The rest of this manual speaks of Claude. ChatGPT works the same way, except for this:

- **It works in a sandbox**, a closed area that your computer guards. In it, ChatGPT runs commands without asking. It can change files in this project only. It can read other files on your computer, but not the places where sign-ins, keys and other apps' data are usually kept. Conflab closes those by a list, which cannot name every such place.
- **Its commands can use the internet**, on a Mac: they can download, install a project's packages and start a local server. They cannot install a program for the whole computer. On Windows they have no network, so run such a command yourself there. Searching the web works on both (see "The internet" in section 7).
- **No projects with Git LFS** (a way to keep large files), and none whose Git settings start a file of the project. The page says so before anything is sent.
- **No project hooks** (scripts that Git starts by itself) when Conflab saves and shares its work.
- **Being tried out on Windows** (next part).
- **Not tested on Linux.**

### ChatGPT on Windows

ChatGPT is being tried out on Windows. Use it only in a project you can afford to lose. Conflab starts it only on a computer where it has seen that Windows keeps ChatGPT inside a project.

1. Install Codex, OpenAI's program that Conflab uses for ChatGPT, as OpenAI's page says: <https://learn.chatgpt.com/docs/codex/cli>.
2. Choose **ChatGPT** under **Your AI**, then **Check this computer**. It takes a few minutes. The check tries, in folders of its own, all that ChatGPT must not do. Nothing is sent to OpenAI, nothing of yours is touched, and what it made is removed.
3. After a pass, sign in with **Continue with ChatGPT**.

- Your virus scanner may report the check. On a computer that your employer looks after, ask them first.
- It needs a sandbox that is part of newer versions of Windows 11. If your Windows does not have it, the page says so, and which version it needs. Claude works all the same.
- **Copy the result** copies which tries passed or failed, with the versions of Windows and Codex, and no names or folders of yours. Send it to whoever helps you.
- After an update of Windows, Codex or Conflab, the computer may have to be checked again.
- If you signed in with an earlier version, **Sign out** is under **Your AI**, also before a check.

## 3. Install Conflab

Most people use the desktop app ([section 12](#12-the-desktop-app)). This section is for the `conflab` command, which shows the same page in your browser.

### The normal way

1. Open a terminal.
2. Run:
   ```
   npm install -g github:conflab-app/conflab
   ```
3. If npm says `Fetching packages of type "git" have been disabled`, you have npm 12 or later, which only installs from GitHub when you allow it. Run this instead:
   ```
   npm install -g --allow-git=root github:conflab-app/conflab
   ```
4. Check that it worked: `conflab --help` shows the options.

### Without installing: clone it and run it with node

1. Open a terminal and go to the folder where you keep your projects.
2. Run:
   ```
   git clone https://github.com/conflab-app/conflab conflab-app
   ```
3. There is nothing else to install. Conflab has no dependencies.
4. Wherever this manual says `conflab`, run `node <path to conflab-app>/bin/conflab.mjs` instead. For example, if `conflab-app` sits next to your project folder: `node ../conflab-app/bin/conflab.mjs` (on Windows: `node ..\conflab-app\bin\conflab.mjs`).
5. To get a newer version later, run `git pull` inside `conflab-app`.

### Windows

- Run the commands in **PowerShell**.
- If `conflab` is not found after installing, close the terminal and open a new one.
- Conflab needs the native Claude Code install (`claude.exe`). If it says "Conflab needs the native Claude Code install", install Claude Code again from <https://code.claude.com/docs/en/setup>.

## 4. Start it

1. Open a terminal.
2. Go to your copy of the shared project (the folder you `git clone`d).
3. Run `conflab`.
4. A page opens in your browser. The terminal also prints the link:
   ```
   Conflab is running for <project>.
   Open http://127.0.0.1:4747/?t=...
   Press Ctrl+C to stop.
   ```
5. Keep the terminal open while you work. To stop Conflab, press Ctrl+C or close the terminal.

Conflab runs once per project folder. If it is already running for this folder (in another terminal, or in the desktop app), `conflab` says so and stops. Use the one that is open, or close it first.

Options:

| Option | What it does |
|---|---|
| `--name "Your Name"` | The name others see. Without it, Conflab uses `git config user.name`. |
| `--port 5000` | The first port to try. The default is 4747. If it is taken, Conflab tries the next one. |
| `--no-open` | Do not open the browser. Just print the link. |
| `--check` | Say whether this computer is ready for Conflab, then exit. |
| `--help` | Show the options. |

`conflab --check` works in any folder. It looks at what the command needs, so not at ChatGPT. It prints one line each for Git, Claude Code and its sign-in, and how to fix what is not ready. It installs nothing. It says so when Git is older than 2.29, but does not look at Claude Code's version or at whether you pay with a subscription or an API account. It exits with 0 when all three are ready, and with 1 when not.

### Keeping the page safe

- The page is only reachable from your own computer (it listens on `127.0.0.1` only).
- The link contains a one-time key (`?t=...`) that is new every time you start Conflab. **Do not share the link.** Anyone with it could act as you while Conflab runs.
- Closing the terminal stops Conflab, and any Claude run it started.

### Using Conflab to work on Conflab itself

Starting, joining and catching up switch the folder Conflab works on to the session's branch and move it to the session's latest commit. If Conflab ran from that same folder, it would change its own code while running. So use two copies:

1. `conflab-app`: the copy you **run**. Make it as in section 3, "Without installing: clone it and run it with node", and leave it alone.
2. `conflab-work`: the copy you **edit** in sessions. Clone the project again next to it:
   ```
   git clone https://github.com/conflab-app/conflab conflab-work
   ```
3. Go into `conflab-work` and run Conflab from the other copy:
   ```
   cd conflab-work
   node ../conflab-app/bin/conflab.mjs
   ```
   On Windows: `node ..\conflab-app\bin\conflab.mjs`

## 5. Using it

### Start a session

A session is a working copy of the code, kept apart from the main version, plus one shared conversation.

1. Open any project that is on GitHub, one you have worked on for years too. Conflab shares the code in this folder as it was last saved in Git, with everything saved before it, as the session's code (`conflab/<session>` on GitHub).

   If this folder has files that are not saved in Git, Conflab lists them when you click **Start**, and nothing is shared yet. Click **Keep them on this computer and start** to go on without them:
   - **New files** stay where they are. Git leaves exactly these files out on this computer (they are added to `.git/info/exclude`, which is never shared), so nobody else gets them. The AI on your computer can still read them. With more than 1,000 new files, whole new folders are left out, with everything that comes into them later. To end it for a file, delete its line there. Two things to know: Git does not protect a file it leaves out, so if the project later gets a file of the same name, `git pull` can write over yours; and if you use `git worktree`, the list counts for all folders of the project.
   - **Changes to files the project has** are put away on this computer, and the session starts from the last saved version. **Bring my changes back**, at the top of the session, gets them back at any time.

   To share them instead, click **Cancel**, look through them with `git status`, save only those with `git add <file>` and `git commit -m "<what it is>"`, then start.

   If this folder has saved work that is only on this computer so far, Conflab lists it before anything is shared. All of it would go out, also files you deleted again: they stay readable in the history. Click **Start and share all of it** only if every line may be read by the others. Otherwise start from a fresh copy of the project. Conflab goes by what this copy last saw of GitHub: after something was removed from the project's history there, run `git fetch` first.
2. In the page, click **Start a session**.
3. Type or paste your first message. Enter adds a line. The first line suggests a session name, shortened to 60 characters. Edit **Session name** to change it. Check the name it will be shared under ("Shared as conflab/..."). If that name is taken, choose the suggested alternative or enter a different name.
4. Click **Start**, or press Ctrl+Enter or Command+Enter. Conflab creates the branch on GitHub and gives you control. For example, “Add a login page” creates `conflab/add-a-login-page`. If the project is public, tick the warning first (see "Public projects" in section 6).
5. Your message goes to Claude as the first prompt. If it cannot go (for example, Claude Code is not signed in), the session is still made, and your message waits in the prompt box at the bottom with the reason above it.

### Invite someone

1. Click **Invite** beside the names at the top (in a narrow window: **Sessions**, then **Invite someone**).
2. Give the person access to the project first, with the right to change it. **Open access on GitHub** opens the page for it. Conflab cannot do this for you.
3. Click **Copy message** and send it to them yourself. It names the project and the session and lists the steps to join. Its last line names the project and the session for **Join a friend**. There is no key or password in it: only someone with access to the project can join.

**Invite** is there until three people are in the session, in a narrow window too.

### Join a friend

In the desktop app, somebody who got an invitation can paste it instead of looking for the session.

1. In Conflab's first window, click **Join a friend…**, paste the whole message and click **Check invitation**.
2. Conflab looks for the project among the folders you opened before. Click **Open** beside your copy, or **Choose the folder…**. Without a copy yet, it shows the `git clone` command that makes one. A folder with another project is refused.
3. The project opens, and Conflab asks whether to join, with the branch your folder switches to. Nothing is joined or switched before you click **Join**. After that, all is as below.

The invitation gives no access. Up to **Join**, Conflab only asks Git on your computer which project a folder belongs to. For a project on a computer at home, or reached by a name from your own SSH settings, the invitation has no line for **Join a friend**, as that address says something about you: the steps in the message still work.

### The other person joins

The first time you join a session in a project, Conflab says what working together means: an AI can run the project's code on your computer, with the changes the others made to it, and everyone who can open the project can read the messages, the answers and parts of what commands print. Only work with people you trust.

If someone with your name is already in the session, Conflab asks whether that is you on another computer. If not, choose another name. It counts for this session on this computer only, and Conflab keeps it when you start the app under another name later.

1. They start `conflab` in their own copy of the project.
2. They choose the session from the list on the left or open **Sessions** in a narrow window. Focus a session to see which branch it will switch to.
3. Their copy switches to the session's code. If they have files of their own there that are not saved in Git, Conflab lists them and asks first: new files stay where they are, on their computer only, and their changes are put away until they click **Bring my changes back**. If the session tracks a file that Git ignores in their copy, Conflab stops the switch and names the file. Move it somewhere safe and join again.

If the project is public, a warning comes first (see "Public projects" in section 6).

A session made by a newer Conflab cannot be opened, and Conflab changes nothing in it. The list says "This session was made with a newer Conflab. Update Conflab to open it." The other sessions still work.

### Prompt Claude

1. The person in control types in the box at the bottom ("Tell Claude what to change next").
2. Click the send button (**Send to Claude**), or press Enter. Shift+Enter starts a new line.
3. Your prompt shows in the chat at once, marked "Sending…", and the box under it says what Conflab is doing: "Getting ready…", "Sharing your prompt…", then "Starting Claude…".
4. Everyone sees the prompt and "Claude is working…". The person in control sees what Claude does as it goes, and has a **Stop** button. The others see Claude's notes and steps arrive in small batches while the turn runs, usually within about 10 seconds. While Claude runs a long command, such as the project's tests, the box names it and the time it started, for example "Running: npm test since 14:05".
5. When Claude finishes, Conflab saves the reply and shares the files Claude edited, and the files of the project that its commands changed. The commit gets Claude's one-line summary as its title. A new file that Claude did not say it wrote is not shared: Conflab asks you about it after the answer.

   Try not to edit files in this folder while Claude works. Conflab cannot always tell your change from Claude's:
   - A file the project already has, changed or deleted by hand while one of the AI's commands runs, goes out with the turn. The same goes for one changed by hand while a Git hook of the project runs, as the turn is saved.
   - Changed by hand at any other time during the turn, it is asked about. A command Claude leaves running in the background counts only until Claude goes on, so what that command changes in the project's files later is asked about too. A deletion has no time of its own, so there Conflab goes by the folder the file was in, and can be wrong when Claude wrote in that folder too.
   - If you edit the same file as Claude, the whole file goes out.
   - A new file you make by hand is always asked about, also when a hook of the project adds it to the commit.
6. **Your copy is on** shows the commit checked in your folder. Another person's copy may still be catching up.

Unsent drafts stay in this tab, separately for each session. Closing or reloading the tab clears them. If the session or person in control changes while a prompt is waiting to send, check the session and send again.

What the others see while the turn runs is only a preview. Under "Claude is working…" it says how long ago their own computer last heard from the computer running Claude, for example "Updated 10 seconds ago". Even while Claude is quiet (one long command), Conflab sends a small sign of life about every 20 seconds. If nothing has arrived for a minute, it says so, for example "No update for 2 minutes. Mia's Conflab may be closed, or one of you may be offline." That means Mia's Conflab may have been closed, or either computer may have lost its connection. The saved reply and its **How Claude got here** section are what count. When the reply arrives, it takes the preview's place. The preview never changes what is saved.

The first prompt of a session is the message you typed in **Start a session**.

You can change **Model** at the bottom of the sidebar or under **Account** in a narrow window. The choice applies to your own Claude.

- **Default (your Claude Code setting)**: Conflab does not choose. Claude Code uses your own setting (in December 2026 that is Opus 5.6, unless you changed it).
- **Opus**, **Sonnet** or **Haiku**.
- **Fable**. It may use usage credits.

Your choice applies from your next prompt. A run in progress keeps the model it started with. Only you see your choice, and it is kept on your computer only, for this project. You can change it whether or not you have control.

To show Claude an image, paste it into the box (PNG, JPEG, GIF or WebP, under 5 MB). It is saved on your computer only, in `.git/conflab/images`, and the prompt gets a marker such as `[image: 0123456789abcdef.png]`. Claude opens the image; the others see only the marker.

If Claude could not finish your last prompt (for example, you hit your usage limit), a **Try again** button appears next to the box. Switch model or wait, then click it to send the same prompt again.

Each reply is headed with whose Claude ran it ("via Mia's Claude"). Under the heading is a folded section, **How Claude got here**, with Claude's notes and steps in order (for example "Read src/app.js" or "Ran npm test"). Click it to open it. A step that ran a command opens too: click it to see what the command printed (the end of it, cleaned; see section 6). A step can be marked *not allowed*, *failed* or *shortened* (only part of its output is kept).

The chat keeps every prompt and reply, including for people who join later. It opens with the latest 60 entries. Choose **Load earlier messages** at the top to read more. **How Claude got here** keeps every message Claude wrote during that turn. A very long turn keeps only the latest of them, and a line in the section says how many were left out (see section 6). Two things are not shown: messages written by a helper that Claude starts for itself, and Claude's private reasoning.

Under the reply are the files that changed and the commit number. Click a file name to see the lines added (green) and removed (red) in that file. Click the commit number to see everything that changed in that reply. If your computer does not have that change yet, the window says so. To look at the file itself, such as a web page or a presentation, click the small folder beside its name: Finder or Explorer opens and points at the file (on Linux, its folder opens). Conflab never opens or runs the file for you. The button is there when the file is in your folder.

If Claude was not allowed to run something, a grey line under the reply says so, for example "2 commands were not allowed". Click it to see them (see section 7).

### Look at what the AI made

When an answer makes or changes a web page (`.html`) or a picture (`.svg`, `.png`, `.jpg`, `.webp`, `.gif`, `.avif`), a card for it appears under the answer. Ask for a mock-up, a design or a diagram, and the AI makes such a file, usually in the folder `mockups`.

1. Click the card. The page or picture opens beside the chat, for you only. In a narrow window it takes the whole window.
2. The arrows go through its versions, one for each answer that changed it. While you look at the newest, the next one takes its place by itself.
3. **Phone width** shows a page as wide as on a phone.

To say something about one spot, click **Mark something** (the pencil). Then click the spot, or draw a circle round what you mean, and write your note. Without control, **Share note** makes it a suggestion ([Suggest something](#suggest-something)): everyone sees it, with your circle or a pin on the spot. With control, **Add to my message** puts it in your prompt box. Either way the note says in words which part you mean, so the AI understands it.

A preview is closed off, as a page that an AI wrote should be:

- It shows files as they were shared with that answer. It cannot reach your other files, Conflab itself or your sign-ins.
- It has no internet. If the page wants something from there, such as a font, a line above it says from where. **Allow it for this preview** lets it in, and then the page can also send out what is in this project.
- A link that leads out of the project is not followed.

A page that must be built first, as in many app projects, does not show here: it needs the project to run.

### Run the project beside the chat

**Run project** is at the top when the project has a `package.json` with a `dev`, `start` or `serve` script. It opens a panel with the exact commands. Nothing runs until you click **Start**, or **Install and start** when the project's packages are missing.

**This runs the project's code on your computer.** It can do whatever you can: read your files, use the internet. Everyone in the session can change that code, and so can the AI. Start it only if you trust them. A preview of a single page, described above, is closed off; this is not.

- It runs for you only. The others start it on their own computers, if they want to.
- Most projects show a change by themselves when an answer changed a file. If not, click **Reload**, or **Stop** and start again.
- **Mark something** works here too. The note names the page, such as `/about`.
- **Open in browser** shows the site in your own browser. Some sign-ins, pop-up windows and downloads work only there.
- **Stop** ends it, and so does closing the project in Conflab.
- If it does not start, the panel shows what the project said. With control, **Add this to my message** puts that in your prompt box.
- Installing can change files of the project, such as `package-lock.json`. They are then listed as your own changes. The packages themselves (`node_modules`) are never shared.


### Review local changes

Files that are not shared yet are listed at the top of the page: your own changes, and files Claude did not say it made. Your next prompt and passing control wait until you choose, for each file or for all:

- Click a name to see what is in it. That shares nothing. **Show in folder** points at the file.
- **Keep on this computer** is for new files. Git and Conflab then pass over the file. Conflab never shares it, not even after it was set aside and brought back. To undo it, delete its line in `.git/info/exclude`. If Claude later writes such a file with its edit tool, a line under the answer says that it was not shared, on your own page only. **Stop keeping** beside it deletes the line for you, and Conflab then asks about the file as about any new one.
- **Share** opens **Review changes**, described next. It needs control: without it, ask for control first.
- **Set my changes aside and catch up** is there for files that cannot be kept, and while you do not have control.

A folder with only new files in it is one line, with their number.

A project inside the project (a Git submodule) counts as changed when it is at another commit. Changed files inside it are not listed and nothing waits for them: Conflab cannot share them. Save and share them in that project itself. **Set aside** leaves them as they are.

**Review changes** shows the name the changes will be shared under, the file names and any changes you saved with Git. Click a file name, or a saved change, to see the lines added (green) and removed (red) before you share them. You see what was reviewed, even if the file has changed since. A picture or a presentation cannot be shown as text: the window gives its size, and **Show in folder** points at the file. All this stays on your computer until you share it. **Cancel** leaves the files as they are. **Share changes** shares all listed work and keeps you in control. If anything changed after the review, review again. To share only some files, choose **Share** beside each of them. If Conflab says some changes are marked in Git for the next save and others are not, run `git reset` in this folder (it removes the marks and keeps every change), then review again.

**Set my changes aside and catch up** keeps the work on this computer. Polling never publishes a commit you made by hand. After a restart, Conflab can resume a saved turn only when its recorded commit still matches the folder and the unanswered prompt.

If someone changes the session's code on GitHub directly, outside Conflab (from an editor, from the GitHub website, or with Git), Conflab keeps those changes and takes them in as the session's code. The conversation gets one line saying who made them and what they wrote about them, and every folder with nothing of its own moves on to them. A turn that finishes meanwhile is put on top of them and shared as usual. If that turn changed the same place, or the changes from outside include a file you have in this folder yourself, nothing of the turn is shared: Claude's changes stay on this computer, and the reply says so and what to do. Either click **Set my changes aside and catch up**: Claude's changes from that turn stay on this computer under the name `conflab-aside/<session>-<date and time>`, they are not shared, and your folder comes back in step. Or put the two together by hand:

1. If the message names files of yours to move out first, move them out of this folder before anything else. They are yours, not part of the session's code, but the session's code now has files with the same names, and the next command will write over a file Git is told to leave alone (`git pull` has no way to stop that). Keep them outside this folder or under other names: put back, your file shows as a change to the session's copy, and sharing it through Review would send it to everyone.
2. Run `git pull --no-rebase --no-edit origin conflab/<session>` in this folder. It brings in the session's shared code and combines it with Claude's changes.
3. If Git answers "Automatic merge failed", open the files it names after "CONFLICT" and fix the places marked with `<<<<<<<` and `>>>>>>>`. Then run `git commit -a --no-edit`. It saves the combined files. While Git is in the middle of combining, the message at the top says how to finish (`git commit -a --no-edit`) or cancel (`git merge --abort`) instead of these steps.
4. Choose **Review changes**, then **Share changes**. Review refuses a file that still has both lines Git puts around two versions of one place (lines starting with `<<<<<<<` and `>>>>>>>`), and names the files: keep the version you want, delete those lines, then review again.

### Decisions

Each session has a list of what you decided and what you ruled out, so nobody (and no AI) has to dig it out of the chat again. **Decisions** at the top opens it.

- What you decide in a message ("we should make it in Rust"), and what an AI decides or rules out in its answer, is added by itself. It shows under that answer once the answer is finished, not before. **Undo** takes it out again. Ideas you are only weighing are left out.
- Everyone who has joined can add, change and remove entries, with or without control. **Add a decision** adds one by hand, with a reason if you like.
- When a new entry takes the place of an old one, the answer shows which one ("Replaces ..."). The old one stays in the list, struck through. An AI does not always say in its answer that it went against an entry, so look at that line.
- **Bring in an outside chat** is for work you did somewhere else, for example in a chat on a website. Paste the chat or your notes. Your own AI suggests entries, which uses one prompt of your plan. Only what you then add is shared, never the pasted text.
- Every AI in the session gets the whole list. After control is passed, the next AI also gets a short account of how the last answers were reached. In a long session, older messages are shortened for it, and the oldest can be left out. Before you pass control, Conflab says about how many. The list always goes along in full, so put there what must not be lost.

The list holds 40 entries, each up to 200 characters. Everyone who can read the project on GitHub can read it.

### Pass control

Passing shares the handoff note and transfers control. It never commits local files.

1. Click **Pass to** and the person's name. If they requested control, use the request above the prompt box.
2. Add a note if you like ("Add a note (optional)").
3. Choose **Pass control to** with the recipient’s name. Escape cancels before you confirm. They write the next prompt. You keep seeing every reply.

### Suggest something

Without control you can still say what you would do next.

1. Type it in **Suggest something to** and the person's name, at the bottom, and click **Share** (or press Enter; Shift+Enter adds a line).
2. It appears above the prompt box for everyone, within a few seconds. The person in control clicks **Add to draft**, which puts it in their own prompt box to change or send, or **Dismiss**. You then see which. A draft may still be changed, or not sent. **Take back** removes your own.

Conflab does not tell the AI of a suggestion unless someone sends it as a prompt. (It lies in the project's shared data, as the conversation does: an AI that goes looking there could find it.) A suggestion waits until it is answered, also while the AI works and after control is passed. Each person can have five waiting, of up to 2,000 characters each. If you get control while you are typing one, your words move to the prompt box.

A Conflab older than 0.5 does not show suggestions.

### Ask someone to check

Ask another person to try something on their computer and say how it went. Nobody needs control for it.

1. Open **Decisions** and click **Ask for a check**, or the person with a tick on a decision. Write what they should try, at most 500 characters.
2. They see it above their prompt box, with the version of the code it is about, and choose **Looks good**, **Needs fixing** or **I can't check**, with a few words. Nothing runs by itself on their computer: they open or start the project as they always do.
3. You see the answer, with the version they had. With control, **Add to draft** puts it in your prompt box to change or send. **Close** puts it away; it stays under **Checks** in the Decisions panel.

An answer is about the version in the person's folder. While their folder has changes of their own, or is not on the session's code, they can only say **I can't check**. If the code changed since, the answer says that it may no longer be true, and **Ask again** asks about the code now.

Conflab does not tell the AI of a check unless the person in control sends it. Each person can have three waiting. The last 20 answers to each person are kept, also after control is passed. A Conflab older than 0.6 does not show checks.

### Request control

1. If someone else has control, the bottom of your page says "<name> has control" and shows **Request control**. Click it.
2. The person in control sees "<name> is asking for control" with **Pass to** and the requester’s name alongside **Decline**.
3. A countdown shows when you can take control. You can **Cancel** your request at any time.

### Take control

If your request gets no answer for two minutes, the page says "No answer from <name>." and shows **Take control**. If their AI is seen working, it says so instead, and the button is **Take control anyway**: it is best to wait then.
Use it only when the other person is really gone. Work on their computer that never reached GitHub is left out.

### While you were away

When a reply arrived while you were not looking, a card called **While you were away** sits at the top, also when control was passed to you meanwhile. It lists, per person, one line for each reply and the files that changed.

- **Show me** takes you to where the new part starts, marked "New since you were away".
- **Got it** closes the card.

### Set aside

Sometimes your copy of the code is not as the session has it: you changed files yourself, or someone took control while you were away. The warning shows your local commit and the target for the session. When offline, it shows the last known target. Conflab never overwrites your work.

1. Click **Set my changes aside and catch up**.
2. Conflab keeps your work and brings your copy in step. It tells you where your work went:
   - changed files are put away on this computer. **Bring my changes back** gets them back, right then or later: the button stays for as long as they are put away. A file that nobody changed meanwhile comes back as it was, byte for byte: also its line ends, and who may read it. One that the session changed too stays as the session has it, and your version is put beside it, for example as `Kitchen trial (Jonas).pptx`. A file you had deleted and the session changed stays. A line says what came back. Your files then show as changes that only you have. To share them, ask for control, then choose **Share**.
   - saved changes (Claude's from a turn that was not shared, or ones you saved yourself) are kept on this computer under a new name, `conflab-aside/<session>-<date and time>`. They are not shared.

If you ran `git stash pop` yourself and Git stopped half way ("Git stopped half way while it put your changes and the session's together"), click **Keep both versions**: it ends that in the same way. A merge or rebase you began yourself is left alone; the message says how to finish or cancel it.

You cannot take control until your copy is in step: set your changes aside, take control, then bring them back. Someone can also pass it to you, with your changes where they are, and you can then share them.

### The Project screen

Click **Project** at the top of the list of sessions. It shows where the work of the whole project stands on GitHub.

- **Where things stand** has one line per branch: `main`, `develop` if the project has one, each session that still has its branch on GitHub, and, behind a button such as **Show 3 more branches**, the project's other branches. Each line shows its latest changes as dots, and says how much of it is not in `develop` (or `main`) yet, for example "3 turns not in develop yet".
- **The story so far** lists the changes of those branches, newest first: who made each one, what it says, when, and how many files it changed, with lines that show where branches split off and were merged. Click a person to see only their changes, or a branch's name above to see only that branch's. **Show earlier** shows older changes. Conflab reads the latest 2,000 changes; the list says so when there are more.
- A **circle** marks a session turn. A **square** marks another commit, such as a manual edit or a merge. Colour identifies the person. Grey means Conflab could not match the author to a person in the project’s sessions.
- Click a dot or a change in the list to see who made it, when, what it says and which files it changed. With the keyboard, move between the dots with the arrow keys, or through the list with the up and down arrows, Home and End, and press Enter. **See changes** shows the code changes. **Open in chat** shows the turn in its session's chat. For a session other than the one you are in, this opens that session exactly as choosing it in the list does: your folder switches to its branch.
- The screen itself changes nothing in your project. While it is open, it checks GitHub about once a minute.

### Why a file changed

Click a file or a change under an answer, or **See changes** on the Project screen. At the foot of the window, **Why this changed** unfolds the message that was sent, who sent it to which AI, and what the AI answered in short. **Open in chat** goes to that message. It is there for the session you are in; for another session, the window names it.

Conflab shows this only where its own record names the change. For a change made outside Conflab, or where it is not certain, it says **No linked conversation** and does not guess. It explains a change as a whole, not each line.

### Other things on the page

- **Expand** spreads the chat into one column per person. **Collapse** folds it back.
- A block of code or a command in an answer has a copy button at its top right.
- Click a person's name at the top to see only what they contributed. Click **Show everyone** to go back.
- The page follows your computer's light or dark setting. To choose yourself, click the moon or the sun next to your name (at the bottom of the sidebar, or under **Account** in a narrow window). In the Conflab app the choice counts for all its windows and is kept. Once you choose what your computer has anyway, Conflab follows the computer again.

## 6. What is shared, and what never is

**Saved on GitHub**, on a separate branch per session (`conflab-data/<session>`), not mixed into the code:
prompts, Claude's finished replies, the one-line summaries, Claude's notes and steps, the end of what each command printed, which files changed, which commands ran or were refused, the decisions list with who added or changed each entry, suggestions with who wrote and answered them, checks with who asked and what was answered, who has control, and who is asking for it.
A suggestion that was taken back or dismissed is gone from the page, but stays in that branch's history.
**Anyone who can open the GitHub project can read all of it.** In a public project, that is anyone on the internet (see "Public projects" below). Do not paste secrets into a prompt.

**While a turn runs**, its progress is kept in one temporary place on GitHub, `refs/conflab-live/<session>`. It is not a branch, so it does not show in the branch list. Conflab removes it when the turn ends. If that fails (for example the connection dropped, or Conflab was closed mid-turn), it is removed when the next turn in that session sends its first progress, or, after Conflab was closed mid-turn, when it is next opened. It holds the same cleaned notes, steps and command output that are saved with the reply (a very long turn sends fewer of them), Claude's status line, who sent it and when, and which prompt it belongs to, and nothing else. The small commits that carry it name Conflab, not you, and give their time in UTC, not in your time zone. Conflab keeps its working files for this in a folder of its own inside the project's `.git` folder (`.git/conflab/live`) and removes them when the turn ends, so the project's own git storage is not filled.

**How Claude got here.** With each reply, Conflab saves Claude's notes, its steps (for example "Ran npm test"), and the last 40 lines of what each command printed, at most 4,000 characters per command. Everyone in the session sees them. Before any of it leaves your computer, Conflab cleans it:

- the project folder and your home folder are shortened (to `.` and `~`),
- your user name, your computer's name and email addresses are replaced (with `<user>`, `<computer>` and `<email>`). Some words are left alone: a user name shorter than 3 characters, a common word such as `admin`, and a word that is part of your own name as the session shows it. For example, if your user name is `mia` and your name in the session is Mia Winter, "Mia" stays. Your home folder is still shortened to `~`,
- things that look like passwords, keys or tokens are blanked (`<secret>`).

Cleaning cannot catch everything. If a command or Claude's reply contains a secret in an unusual form, it is shared with everyone in the session and stays in the chat's history.

The contents of files Claude only reads or searches are not shared this way: a step says "Read src/app.js", not what is in the file. Only what commands print is kept, so a command that prints a file (for example `cat`) shares what it printed.

Claude's final reply, its one-line summary and any error message are cleaned in the same way as the notes and the command output. So a reply that explains code can show `<secret>` where a line looks like a password or token being set, for example `API_TOKEN=<secret>`. Code that sets a password or token from something is changed too: `password = getPassword()` reads `password = <secret>`. A bare type or empty value is left as it is, such as `password: string` or `token = None`. And a word that happens to be your user name or your computer's name is replaced, unless it is part of your own name as the session shows it.

A very long turn keeps only its latest notes and steps: the saved reply keeps the latest 400 of them, and a line at the start of the section says how many earlier ones were left out. If they are still too long to save, the oldest command outputs are left out first. A single message from Claude longer than 8,000 characters is shortened in **How Claude got here** and marked *shortened*.

Seeing what changed in a file or commit (section 5) shares nothing new. Your own computer works it out from the code it already has.

**The Project screen** (section 5) shares nothing new. Each computer draws it from the project's history and from the session chats, which everyone in the project can already read. To tell who made a change outside Conflab, Conflab compares the email address and the name git recorded with the ones on that person's turns. It uses them only for that, on your computer, and never shows an email address. Opening the screen updates Conflab's copy of every branch on GitHub, as `git fetch` does, so you will see them with `git branch -r`. It never touches your own branches or files.

**Your sign-in** never reaches the shared project, the other people or anyone who makes Conflab.

- **Claude:** your sign-in stays with Claude Code. Conflab never sees or stores it. It only asks Claude Code whether and how you are signed in. To sign out, run `claude` and type `/logout`.
- **ChatGPT:** Conflab keeps a sign-in key and your account's email address and ID on your own computer, in one file outside every project, encrypted with your system's key store (the Keychain on a Mac). It gives a short-lived key only to the Codex program, the part of ChatGPT that does the work on your computer. It talks about your sign-in only with OpenAI. To sign out, choose **Sign out** under **Your AI**. That signs you out in every project on this computer: Conflab ends the sign-in at OpenAI and deletes the key here. The email address and ID go with the last account you sign out. If OpenAI does not confirm, Conflab says so and links to the ChatGPT settings, where you can end it yourself.

**Email addresses:** Conflab puts none in the conversation, and replaces those in replies and command output (see above). What you type in a prompt is shared as you typed it. The code commits carry the name and email address your Git is set up with, as every Git commit does.

**Never shared by Conflab:** the AI's own conversation files, its private working-out, and anyone's personal Claude or ChatGPT setup (personal instructions, plugins, connectors). The conversation files stay on the computer the AI ran on: Claude's with Claude Code, ChatGPT's in Conflab's own folder. Signing out does not delete them.

**Kept on your computer only:** how you pay for Claude, and what your replies cost with an API account.

Each person's Claude runs with personal customisations switched off. It is given only what is part of the shared project, so it behaves the same for everyone.

Conflab also ignores the project's own Claude settings (`.claude/settings.json` and `.claude/settings.local.json`). It runs Claude with `--setting-sources user`. So a collaborator cannot change what your Claude may do by committing a settings file.

**Open for review** (section 9) puts the session's name, the one-line summaries and the decisions in the address of a GitHub page. They reach GitHub when that page opens, and your browser keeps the address in its history. Others see them only when you create the pull request.

### Public projects

In a public project, anyone on the internet can read the conversation. Conflab checks this when you open a project, and again before you start or join a session if the last answer is more than ten minutes old. It asks the site that hosts the project (its `origin`) with one plain web request and no sign-in, as a stranger would.

- **Public:** before you start or join a session, Conflab says "This project is public" and "Anyone on the internet can read this conversation and its decisions, including after the session ends." You must tick "I understand that anyone can read it" to go on. The tick is remembered for this project on this computer. In a session, **Public** next to the project's name shows the warning again.
- **Public since the last check:** nothing more of yours goes out (a prompt, a suggestion, a decision, a note or your own changes) until you have ticked the same line. While you work, Conflab asks again at most every ten minutes, so something you send in between can still go out. The page also says "This project is now public. Anyone can read the conversations already in it." until you close that line.
- **No clear answer:** the start form says "Conflab could not check whether this project is public." You can still start. This is also what you see for an SSH address on a server of your own, unless that server asks for a sign-in on the web, and for an address Conflab cannot read.

Conflab does not remove what was already shared, whether the project turns public or a session ends.

## 7. What Claude may do

This section is about Claude, apart from "The internet", which is about both. ChatGPT works in a sandbox instead (section 2).

Claude runs on your computer, on your account. Without asking, it may:

- change files in the project,
- search the web and open web pages, and
- run these commands (and anything after them): `git status`, `git diff`, `git log`, `git show`, `npm install`, `npm ci`, `npm test`, `npm run`, `node --test`, `pytest`, `python -m pytest`.

Anything else Claude asks to run is refused. Claude carries on, and a line under its reply says how many commands were not allowed. Click it to see them.

This is not a wall around the project's own code. `npm install`, `npm test`, `npm run` and the test commands run what the project's files say, and that code can do on your computer whatever you can. Everyone in the session can change those files. So only work with people you trust, and look at what they changed when in doubt.

### The internet

Claude and ChatGPT can both search the web and open web pages, as they do in their own apps. You do not have to turn it on. The steps under a reply say what was searched for and which pages were opened, and everyone in the session sees that. When ChatGPT opens a page from its search results, the step does not say which one.

- **What leaves your computer:** the search words and the addresses, as well as your prompt. Both AIs are told to put nothing private in them.
- **A command can send files out.** On a Mac, ChatGPT's commands can read most files on your computer (section 2 says which are closed) and can use the internet. So a command could send out what it can read. The same goes for a command you allow Claude, and for `npm install`, which runs what the packages bring along.
- **A web page can hold text that tries to give the AI orders.** Both are told to treat a page as information only, but no AI is safe from this. Look at the steps and the changed files after a turn that read pages you do not know.
- **Bring in an outside chat** (section 5) stays without the internet.

### Changing your own list

Your list is yours alone. It is not shared.

1. Stop Conflab (Ctrl+C). Conflab rewrites the file while it runs, so edit it only while Conflab is stopped.
2. In your copy of the project, open `.git/conflab/local.json` (on Windows `.git\conflab\local.json`). The `.git` folder is hidden, so you may need to show hidden files, or open it from your text editor's Open dialog.
3. Find `allowedTools`. It holds the full list. Each command appears twice, once for `Bash` and once for `PowerShell` (Windows):
   ```json
   "allowedTools": [
     "Bash(git status *)",
     "PowerShell(git status *)",
     ...
   ]
   ```
4. Add the commands you want, in the same form. For example, to allow `node`:
   ```json
   "Bash(node *)",
   "PowerShell(node *)"
   ```
5. Save and start Conflab again.

The list in the file replaces the default list. If you remove the line `allowedTools`, Conflab goes back to the default. Searching the web and opening pages is not in the list and always works.

**Warning.** Commands like `npm test`, `npm run`, `node --test` and `pytest` run the project's own scripts, and anyone on the project can change those scripts. Allowing them means you trust your collaborators to run code on your computer. Only work with people you trust.

## 8. When something goes wrong

| What the page says | What to do |
|---|---|
| Claude Code is not signed in with your Claude subscription. | Click **Sign in to Claude Code** and sign in with your Pro or Max subscription in the browser. Or run `claude auth login` in a terminal. Then send the prompt again. |
| Claude Code is not signed in with your API account. | You chose **My API account**. Click **Sign in to Claude Code** and sign in with that account in the browser. Or run `claude auth login --console` in a terminal. Then send the prompt again. |
| Conflab does not use the API key in ANTHROPIC_API_KEY. ... | You have only an API key in your environment. Click **Sign in to Claude Code**, or run the command shown with it in a terminal. Then send the prompt again. |
| Claude Code has an API key in its own settings (ANTHROPIC_API_KEY). ... | Take `ANTHROPIC_API_KEY` out of the `env` part of your Claude Code settings. Code in the project could read it there. To pay with your API account, run `claude auth login --console` and sign in. |
| Claude could not run on this computer. (in the shared chat) | Claude Code ended with an error for the person who sent the prompt, for example about their sign-in or account. Their own page says what it is. Once it is solved, they can send the prompt again. |
| Claude reached a usage limit on this computer. (in the shared chat) | The person who sent the prompt has used up a limit of their plan or account. Their own page says what Claude Code said about it, often with the time it resets. They can send the prompt again then, or pass control to someone else. |
| ChatGPT could not run on this computer. / ChatGPT reached a usage limit on this computer. (in the shared chat) | The same, for someone whose prompts go to ChatGPT. Their own page says what it is and what to do. |
| Conflab was closed while ChatGPT worked here, and "..." is new since then. ... | ChatGPT, or you, made a Git repository inside the project. If it is yours, click **It is mine, keep it**. That button is missing when the repository has settings that can start programs, or that Conflab does not know: let Conflab move it, and put it back yourself later. If you do not know it, click **Move it out of the project**: nothing is deleted, and the chat says where it is. |
| Conflab cannot look into "...". ... Until then Conflab does not use Git in this folder ... | Do what the line says. Your files stay where they are, and Conflab goes on by itself after that. |
| Claude Code is signed in to an API account, which Anthropic charges for every prompt. To use it, choose My API account. | To pay by use, click **Choose My API account**. To use your subscription, run `claude auth login` in a terminal and sign in with it, and remove any API key or `apiKeyHelper` from your Claude Code settings. Conflab did not let Claude do any work. |
| Claude Code is signed in with a Claude subscription. To use it, choose My Claude subscription. | You chose **My API account**. Click **Choose My Claude subscription**, or run `claude auth login --console` and sign in to your API account. |
| Conflab cannot tell how Claude Code is paid for. Choose My API account if it is signed in to one. | If it is signed in to an API account, click **Choose My API account**. If not, run `claude auth login` in a terminal and sign in with your subscription. |
| Claude Code is set up to use another provider. Conflab works with a Claude subscription or an API account from Anthropic. | Claude Code is set up for another provider, such as Amazon Bedrock. Remove that from your Claude Code settings, then sign in with your subscription or API account. |
| Claude Code did not say how it is signed in, so Conflab stopped it ... | Update Claude Code, then sign in to it again. |
| Claude Code started in a mode where it cannot edit files, so Conflab stopped it. ... | Start Conflab from a normal terminal window (Terminal on Mac, PowerShell on Windows), not from inside Claude Code or the Claude desktop app. |
| Conflab could not check that Claude Code is signed in with your Claude subscription. (or "with your API account") | Click **Check again**. If that does not help, run `claude auth status` in a terminal and fix what it shows. If it hangs, update Claude Code. |
| Conflab could not check your Claude sign-in: Claude Code did not answer within 15 seconds. ... | Send the prompt again: Conflab then checks once more. If it keeps happening, run `claude auth status` in a terminal, and update Claude Code if that hangs. |
| Claude Code was not found. Install it and sign in: ... | Install Claude Code from <https://code.claude.com/docs/en/setup>, then restart Conflab. |
| Conflab needs the native Claude Code install. | Windows: you have the older npm version of Claude Code. Install the native one from the same page. |
| Cannot reach GitHub (at the top) | Check your internet. Conflab keeps trying by itself. |
| You can read this project but not change it. Ask its owner to add you as a collaborator. | Your account may read the project but not push to it, and Conflab needs both. Ask the owner, then come back to the page: Conflab checks again, at most once a minute. The line also goes away once something of yours was sent to GitHub. |
| This session was made with a newer Conflab. Update Conflab to open it. | Get the newest Conflab (section 3, or section 12 for the app). Nothing in the session was changed. |
| Claude is working on this in another Conflab under your name. (under your prompt) | You sent this prompt from another Conflab: another computer, or another copy of the project. Wait for the reply there, or click **Stop that turn** to end it. Until then you cannot send a prompt here. If no Conflab is running that turn any more (it was closed, or it is an older version), **Stop that turn** clears it. |
| Claude is still working on your last prompt in another Conflab. Wait for it, or stop that turn. | The same: wait, or click **Stop that turn**. |
| This turn was marked as stopped from another Conflab under your name, so Claude was stopped here and its reply was not shared. File changes it had already made are kept. If you did not do that, another Conflab is running for this project, maybe an older version: close it. | Someone clicked **Stop that turn** in another Conflab under your name. If that was not you, close the other Conflab. File changes of the stopped turn stay on this computer only: click **Set my changes aside and catch up** (see section 5), then send the prompt again. |
| Waiting to save the last reply to GitHub. | GitHub was unreachable when the reply finished. Wait: Conflab saves it when GitHub is back. You cannot send a new prompt until then. |
| An error at the top after Claude finished | Conflab could not save the turn for another reason, for example a git hook or GitHub refused it, or git took too long. Conflab tries again by itself; fix the cause and it saves the turn. Once the save has failed three times in a row, **Stop** appears under your prompt: click it to end the turn without saving. Its file changes stay on this computer, to set aside. |
| You have changes that are not shared yet | Nothing is wrong: you changed files in this folder yourself, and only you have those changes. With control, choose **Share** (or **Review changes**), then **Share changes**. Without it, ask for control first. New files you can also keep on this computer. Or click **Set my changes aside and catch up** (see section 5). |
| You are out of step, with "The session has gone on, and this folder could not follow: you have changes of your own here (...), and Conflab will not overwrite them." | Click **Set my changes aside and catch up** (see section 5). |
| The session has "..." and "...". On this computer the two names are one file, so nobody can work on the session's code here, ... | The session has two files or folders whose names differ only by capital letters, or by how an accent is stored. Macs and Windows keep one file for both names (Windows only for capital letters); most Linux computers keep two. Conflab then changes nothing in your folder and shares nothing from it, as it would be done to both files. You can read along and pass control. Rename one of the two on GitHub, on the branch the message names: your folder then catches up by itself. If you had changed the file, click **Set my changes aside and catch up** first. If you joined while the message was there, join the session again. If it says "This folder and the session's code together have both ...", your own changes are in the way of the two being put together here: **Set my changes aside and catch up** keeps them on this computer. If you brought both names in with your own `git pull` and then pulled the rename too, Git may have deleted the one file of both: Conflab puts it back once, and does not take that for a change of yours. Delete it again if you do want it gone. What Conflab moved out of the way stays in `.git/conflab/apart`. On a Mac, your own Git may list a file whose accent is stored as a character of its own as new, although it is not: leave it as it is. |
| The session has a file whose name is too long for this computer: "...". ... | Give the file a shorter name on GitHub, on the branch the message names. Your folder then catches up by itself. On Windows, Conflab does bring in paths of more than 260 characters, but Explorer and other programs may not open them, and your own Git would take them for deleted. So once the session has such a path, Conflab sets `core.longpaths` to `true` in this clone's own Git settings. If you have set `core.longpaths` to `false` yourself, Conflab leaves that and does not bring the file in: give it a shorter name, or run `git config core.longpaths true` in this folder. |
| You are out of step, with "<name> took control while you were away. Work that had not reached GitHub is still on this computer." | Click **Set my changes aside and catch up**. Your work is kept. |
| You are out of step, with "That turn was ended before its work was shared. Its file changes are still on this computer only." | A turn of yours ended before its work reached GitHub. This happens when it was ended from another Conflab under your name, with **Stop** after its save kept failing, or when Conflab was closed in the middle of a turn that had already changed files. Click **Set my changes aside and catch up** to carry on. Your work is kept on this computer (see "Set aside" in section 5). To get the changed files back later, click **Bring my changes back**. |
| The last turn was ended before its work was shared, and its file changes are still in this folder. Set them aside first. | You tried to start a new session while the files changed by that ended turn are still in this folder. The new session would take them along. Open the session that turn was in and click **Set my changes aside and catch up** in the "You are out of step" message at the top. Then start the new session. To get the files back later, open that session again and click **Bring my changes back**. |
| Conflab could not note in this folder that the last turn was ended before its work was shared: its settings file could not be saved. It keeps trying. Set that turn's file changes aside before you close Conflab. | Conflab keeps a note of that ended turn in its settings file in this folder (`.git/conflab/local.json`), so that it still knows about the turn after a restart. Saving that file failed, for example because the disk is full or the file cannot be written. Until the note is saved, Conflab only remembers the turn while it stays open. Click **Set my changes aside and catch up** before you close Conflab. Then check that the disk has space and that the file can be changed. The message goes away once the note is saved. |
| You are out of step, with "This folder has saved changes that are not in the session's shared code, and the session has changes this folder does not have. ..." | This folder has saved changes the session does not have: Claude's from a turn that could not be put on top of changes made outside Conflab, or ones saved by hand (`git commit`, `git commit --amend`). Click **Set my changes aside and catch up** to go on without them: they stay on this computer under the name `conflab-aside/<session>-<date and time>` and are not shared. Or run the commands the message gives, in this folder, then choose **Review changes** (see the end of "Review local changes" in section 5). |
| Someone changed this session's code outside Conflab, in the same place Claude just changed. Claude's changes from this turn are saved on this computer but not shared. ... (in a reply) | If the reply names files of yours to move out first, move them out of this folder first. Then run `git pull --no-rebase --no-edit origin conflab/<session>` in this folder. If Git answers "Automatic merge failed", open the files it names after "CONFLICT", fix the places marked with `<<<<<<<` and `>>>>>>>`, then run `git commit -a --no-edit`. Then choose **Review changes** and **Share changes**. Or click **Set my changes aside and catch up** to go on without Claude's changes from that turn: they stay on this computer under the name `conflab-aside/<session>-<date and time>` and are not shared. |
| Someone changed this session's code outside Conflab, and their changes include files that are your own files in this folder, not part of the session's code: .... (in a reply) | The changes from outside add files that you have in this folder yourself (often a settings file that Git is told to leave alone). Conflab did not touch them. Move those files out of this folder, then go on as in the row above (the reply names them again before the first command). **Set my changes aside and catch up** also puts them away first; **Bring my changes back** then puts them beside the session's files of the same names. |
| Someone changed this session's code outside Conflab. You changed some of the same files in this folder just now: .... (in a reply) | You edited files in the seconds after Claude's turn was saved, and the changes from outside change them too. Conflab did not touch your changes. Run `git commit -a -m my-changes` in this folder (it saves every changed file here, to be reviewed with Claude's), then go on as in the rows above. Or click **Set my changes aside and catch up**: it puts your changes and Claude's away safely on this computer. |
| Someone changed this session's code outside Conflab, and this folder changed too before Conflab could put Claude's changes on top of theirs. ... (in a reply) | Something else saved changes in this folder while Conflab was sharing the turn. Go on as in the rows above. |
| The session's code in the shared repository (conflab/...) has changes this folder does not have, so yours were not shared. ... | Do what the message says, in this folder, as written: first move out any files of yours it names, then run `git pull --no-rebase --no-edit origin conflab/<session>`, and, if Git answers "Automatic merge failed", fix the marked places and run `git commit -a --no-edit`. Then review and share again. |
| These files still have the lines Git puts around two versions of the same place, lines starting with <<<<<<< and >>>>>>>: ... | Open each file it names. Where Git could not combine two changes it left both versions, between a line starting with `<<<<<<<` and one starting with `>>>>>>>`, with `=======` between them. Keep the version you want, delete those three lines, then review again. Review checks only the changes you share through it, and only a file that has both kinds of line added (a heading underlined with `=======` is fine). Claude's turns are not checked. |
| This folder has changes that are not shared yet (...). Share them, keep them on this computer or set them aside first. | Choose for the files listed at the top of the page (see section 5). |
| Your copy has changes of its own. Set them aside, then take control. You can bring them back right after. | Click **Set my changes aside and catch up**, then **Take control**, then **Bring my changes back**. |
| This folder has switched away from the session's code. Join the session again from the list. | Someone (or you) switched this folder to other work, for example with `git checkout` or `git switch`. Click the session in the list. |
| This folder has ... new files and ... changed files that are not saved in Git yet | Nothing was shared or changed. **Keep them on this computer and start** (or **join**) goes on without them; see step 1 of starting a session (section 5). |
| GitHub did not take this project's code: it was saved with your private email address, and your GitHub account blocks that. ... | Open [github.com/settings/emails](https://github.com/settings/emails), untick **Block command line pushes that expose my email** and try again. Anyone who can open the project can then see that address in its history. To keep the block, take the "noreply" address from that page, run `git config user.email "<that address>"` in this folder, save one more change with `git commit`, and try again. |
| GitHub's rules for this project did not allow it. ... | Someone set rules for branches on GitHub (**Settings**, then **Rules** or **Branches**). The project's owner has to let branches that start with `conflab/` and `conflab-data/` be made and changed. |
| You joined this session, but this folder could not be switched to conflab/...: ... Fix that, then join the session again. | You are in the session on GitHub, but git could not put this folder on the session's branch. The words after the colon are git's reason, for example another program was using the folder. Fix that, then click the session in the list again: it switches the folder and does not join a second time. |
| Someone called ... is already in this session | Click **Yes, that is me** if you joined from another computer. If not, type another name and click **Join with this name**. |
| Git does not know who you are yet, so your work could not be saved. ... | Run the two commands it names in a terminal, with your own name and email address, then try again. Everyone on a project can see both with your work. GitHub can give you an address that hides your own: look under **Settings**, then **Emails**. |
| This project is still empty, and a session needs something to start from. ... | Open the project on GitHub, add a README there, run `git pull` in this folder and try again. |
| Starting also shares ... earlier saves (commits) that are only on this computer so far | See step 1 of starting a session (section 5). |
| A session with this name already exists. | Pick another name, or join that session from the list. |
| Claude is busy. Trying again (2 of 10). | Nothing. Claude Code tries again by itself. |
| A prompt takes long to start | Close other Conflabs that are open for the same project, in another terminal window or in the desktop app. Then send a prompt and click **Last prompt timing** under your name at the bottom left (make the window wider if the list on the left is not shown): "Last prompt: shared in 0.4 s, Claude started after 1.9 s". If it is still slow, tell us those two numbers and what the box under your prompt said while you waited (for example "Sharing your prompt…"). |
| 2 commands were not allowed (under a reply) | Claude wanted a command that is not on your list. Add it if you trust it (section 7), or do it by hand. |
| Git is still combining changes in this folder. ... | You ran `git pull` and Git could not combine every file. When the files are as they should be (no places marked with `<<<<<<<` and `>>>>>>>` left), run `git commit -a --no-edit` in this folder: it saves the combined files. Or run `git merge --abort`: it puts the folder back as it was before. |
| An earlier Git command in this folder stopped half way. ... | Run the command the message gives (for example `git rebase --abort`) in this folder: it puts the folder back as it was before. |
| The session is changing too fast. Try again. | Click again. |
| Git is not signed in to GitHub on this computer. ... / GitHub did not let you change this project. ... | Sign in once with [GitHub Desktop](https://github.com/apps/desktop), or run `gh auth login`. Check that `git push` works in a terminal in this folder. If it says you may not change the project, its owner has to add you as a collaborator. |
| Any other message about Git or GitHub | It says what went wrong and what to do. Click **Details** under it for Git's own words; they help whoever helps you. |
| Conflab on this computer does not answer. If it does not come back by itself, close Conflab and open it again. | Conflab may have stopped. Open it again; your sessions and files are as they were. |
| Conflab on this computer was restarted or stopped. Close this window and open Conflab again. If you started it in a terminal, use the new link there. | The old page or link no longer works. |
| Open Conflab from the link printed in your terminal. | You opened the page without its key. Use the link from the terminal. |

Messages in the terminal when Conflab will not start:

| What the terminal says | What to do |
|---|---|
| This folder is not inside a git repository. | Go to your copy of the shared project first. |
| This project is only on this computer so far, and Conflab needs it on GitHub. ... | Add the folder to GitHub Desktop and click **Publish repository**, then open it in Conflab again. |
| Conflab looks for the link to GitHub under the name "origin", and here it is called ... | Run the command it names in this folder. Nothing else changes. |
| Conflab needs your name. ... | Run `git config user.name "Your Name"`, or start with `conflab --name "Your Name"`. |
| Port 4747 is in use or not allowed on this computer. ... | Start with `conflab --port 5000` (any number 1024 or above). |
| Conflab is already running for this folder. ... | Conflab is open for this folder already: in another terminal window (it says "Conflab is running"), or in the desktop app. Use that one, or close it first. If you are sure none is open, start again: a Conflab that crashed does not block the next start. |
| Conflab could not write its lock file in this project's .git folder. Close other programs that are using the folder and try again. | Another program holds the project's `.git` folder, or the folder cannot be written to (a virus scanner, a backup or sync tool, or folder permissions). Close programs that use the project folder and start Conflab again. If it keeps happening, check that you can write to the `.git` folder, for example by running `git commit` there. |

## 9. Bringing a session's work into the main version

A session's code is an ordinary branch on GitHub, named `conflab/<session>`.

1. Click **Open for review** at the top (in a narrow window: **Sessions**, then **Open for review**). It is there once an AI has changed something.
2. GitHub opens in your browser with a new pull request, filled in with the session's name, what changed and what you decided. Of a long session, only the latest of these fit. If the project is a fork, GitHub may suggest the original project to merge into: choose the right one at the top. Check the rest and change what you like: nobody else sees it before you click **Create pull request**.
3. Look through the changes and merge it as usual.

If the session already has an open pull request, the page on GitHub links to it. For a project that is not on github.com the button is not there: make the pull request on that site, from `conflab/<session>` into your main branch.

The conversation stays on `conflab-data/<session>`. It is not part of the pull request.

## 10. Known limits and what has not been tested

- **Two people, two computers, once.** On 14 December 2026, two people on two different Claude accounts, one on a Mac and one on Windows, used one session with real Claude Code. Both joined, control passed between them several times, and each person's Claude replied and committed. This was done once, with the version of Conflab from 10 December.
- **Newer features not tried together.** Pasting images, **Try again**, the model picker and **How Claude got here** were added after that. They have not been tried by two people, or on Windows with real Claude Code. The Project screen, each person's colour across the whole project and the decisions list are newer still: two real people have not tried them together. On Windows, only the script below has.
- How command output looks on Windows (PowerShell) has not been checked with real Claude Code. If the shape differs, a step shows without its output.
- Each person has one colour across the whole project, in every chat and on the Project screen. It follows the order in which people first joined any session. When this version arrives, the chats of some older sessions show their colours swapped once. If someone's computer clock is far off, colours can shift once. With more than three people, colours repeat: names and initials are always shown.
- The project colours and the Project screen need an ordinary full clone: in a partial clone (one made with `--filter`), Conflab cannot read the other people's records. The Project screen then shows an error instead of a picture, or, when it can read the branches but not the list of changes, the branches with a note where the list would be.
- Not in main yet is worked out from the history. A session merged on GitHub with "Squash and merge" (or "Rebase and merge") still shows its turns as waiting.
- A merge made on GitHub shows grey when neither the email nor the name GitHub recorded matches the ones that person uses in Conflab.
- Work Conflab saved when a turn was stopped or control was passed, and work Claude saved by itself during a turn, shows as a square in that person's colour, like work made outside Conflab.
- The turn rules are kept by each person's Conflab, not by GitHub. Anyone with write access to the project could change the data branch by hand.
- Conflab checks GitHub every 4 seconds while it runs. While your Claude works, Conflab also saves the turn's progress to GitHub when there is something new, at most about every 5 seconds, and a small sign of life about every 20 seconds while Claude is quiet, so the others can watch it.
- ChatGPT is being tried out on Windows: no ordinary Windows 11 PC has passed the check yet. It has not been tested on Linux (section 2).
- ChatGPT cannot work on a project whose Git settings have a filter (`filter.*.clean`, `smudge` or `process`) with a program that may load files of the project, such as prettier or a script of your own. git-crypt, nbstripout and plain tools such as `sed` work with both. Claude can work on any of them.
- A project with a Git hook that makes a commit of its own after each commit (`post-commit`) does not work: Conflab does not share a turn when another commit is on top of it, and never takes back a commit it did not make.
- **New in 0.6, not tried by two real people yet:** **Join a friend**, **Ask for a check** and **Why this changed**.
- **A message that is missing.** When the saved record of a message is damaged or gone, the chat says so where it was. Conflab cannot bring it back, and the AI does not hear of it.
- **New in 0.5, not tried by two real people yet:** suggestions, alerts, inviting someone and **Open for review**. Whether a Mac shows the notification of an app without Apple's signature has not been checked: the Dock icon moves either way.
- **A Mac and a Windows computer, by script.** On 22 December 2026 the two desktop apps worked in one session on GitHub, with prompts, watching a turn live, passing control, decisions, a lost connection and awkward file names. The Project screen was opened on both. Both used a stand-in for Claude, and the Windows computer was a rented Windows Server, not an ordinary Windows 11 PC.
- **Claude and ChatGPT in one session.** A person on Claude and a person on ChatGPT, both with real accounts, have not done a whole session together. The decisions list was tried with the real Claude and the real ChatGPT, on made-up conversations. ChatGPT often did not say that it went against an earlier decision, so look at the line "Replaces ...".
- **Made for two or three people.** Conflab does not stop a fourth from joining. Three people in one session were tested by script, on one computer. More people did work there too, but colours repeat, the side-by-side view gets cramped, and changes made at the same moment are sometimes refused with "Try again".

## 11. For developers

- Run the tests on your own computer: `npm test`, and `node desktop/test/run.mjs` for the desktop app. They use Node's built-in test runner and need no packages. The engine's tests are in `test/engine-*.test.mjs`, by subject; the files run side by side, at most ten at a time. A stand-in for Claude (`test/helpers/fake-claude.mjs`, chosen with `CONFLAB_CLAUDE`) is used, so no Claude login is needed. GitHub's automatic test runs are switched off for this project. The Windows tests (`test/windows/`, `.circleci/config.yml`) run on a rented Windows computer and are started by hand. On your own Windows computer, beside your work: `node test/windows/home.mjs` in a fresh clone. It writes only in the clone and in one temporary folder that it removes, and ends with one file to send, `conflab-result.txt`, with your name and folders taken out.
- Layout:

| File | What it does |
|---|---|
| `bin/conflab.mjs` | The `conflab` command: options, start, stop. |
| `src/launch.mjs` | Starts Conflab for one folder. Used by the command and by the desktop app. |
| `src/engine.mjs` | Ties everything together for one copy; makes the view the page shows. |
| `src/rules.mjs` | The turn rules (who may prompt, pass, request, take). No I/O. |
| `src/store.mjs` | The shared data branch `conflab-data/<id>`. |
| `src/overview.mjs` | The Project screen's picture: reads the project's branches and history by commit id, and matches commits to turns and people. |
| `src/decisions.mjs` | The decisions list: its entries, limits and what the AIs are told of it. |
| `src/suggestions.mjs` | Suggestions to the person in control: their limits and what the page shows. No I/O. |
| `src/invite.mjs` | The last line of an invitation: which project and session it names. No I/O. |
| `src/checks.mjs` | "Ask someone to check": its rules and limits. No I/O. |
| `src/alerts.mjs` | What the desktop app tells you when you look elsewhere. No I/O. |
| `src/outside-chat.mjs` | "Bring in an outside chat": one prompt that reads a pasted chat and suggests decisions. |
| `src/quote.mjs` | Quotes other people's words in the text for an AI, so that they stay data. No I/O. |
| `src/colours.mjs` | One colour per person across the project. No I/O. |
| `src/codesync.mjs` | The code branch `conflab/<id>`: save, catch up, set aside. |
| `src/put-away.mjs` | Set aside: the person's changes go into one of Git's stashes, byte for byte. |
| `src/bring-back.mjs` | What Set aside put away comes back, with both versions of a file kept. |
| `src/claude.mjs` | Finds and runs Claude Code, checks the sign-in, reads its output. |
| `src/ai.mjs` | The two AIs a person can choose from, and how shared data names them. No I/O. |
| `src/chatgpt.mjs`, `src/chatgpt-login.mjs` | A person's ChatGPT in one project, and the sign-in with ChatGPT. |
| `src/claude-login.mjs` | The button that starts Claude Code's own sign-in. |
| `src/codex.mjs`, `src/tool-run.mjs` | Finds and runs OpenAI's Codex for ChatGPT; what running Codex and Claude Code have in common. |
| `src/contain.mjs`, `src/look-through.mjs`, `src/git-settings.mjs`, `src/leftovers.mjs`, `src/private-files.mjs` | What keeps ChatGPT's work inside its sandbox: read the rule at the top of `contain.mjs` before changing any of them. |
| `src/lock.mjs` | One Conflab per copy of a project. |
| `src/check.mjs` | Checks this computer (`conflab --check` and the app's first window), and whether you may push to the project. |
| `src/visibility.mjs` | Whether anyone on the internet can read the project. |
| `src/update.mjs` | Whether GitHub has a newer Conflab. Used by the desktop app only. |
| `src/trail.mjs` | "How Claude got here": Claude's notes, steps and command output, cleaned and kept within the limits. No I/O. |
| `src/live.mjs` | The live view: a running turn's progress in the temporary ref `refs/conflab-live/<id>`. Publishes, reads and removes it, keeping its git objects in `.git/conflab/live`. |
| `src/memory.mjs` | What Claude is told about the shared conversation. |
| `src/catchup.mjs` | The "While you were away" card. |
| `src/show-file.mjs` | "Show in folder" for a file of an answer. |
| `src/names.mjs` | Names of files that this computer cannot hold as Git has them: two names for one file, accents, too long names. |
| `src/local.mjs` | Your own settings, `.git/conflab/local.json`. Never shared. |
| `src/server.mjs` | The local page's server on `127.0.0.1`. |
| `src/git.mjs`, `src/ids.mjs`, `src/errors.mjs` | Small helpers. |
| `public/` | The page: `index.html`, `app.js`, `render.js` (pure helpers), `text.js` (how the text of answers is read), `style.css`, logos. |
| `test/` | The tests and their helpers. `test/readme-picture.mjs` takes the picture in the README. |
| `desktop/` | The desktop app (section 12). Has its own `package.json`; the rest of Conflab still needs no packages. |

## 12. The desktop app

Conflab also comes as an app for the Mac and for Windows. It shows the same page, in its own window instead of a browser tab, and you start it from the Dock or the Start menu instead of a terminal.

- The app is not signed and does not update itself (see "Updates" below). You download it for Windows or for a Mac with an Apple chip. For a Mac with an Intel chip you build it yourself.
- You still need git, and Claude Code or the ChatGPT app, as in section 2. You need Node.js 22.12 or later only to build the app, not to run it.
- With the app you do not need the two copies from section 4 ("Using Conflab to work on Conflab itself"). The app carries its own copy of Conflab and never runs code from the folder it works on.

### Install it on Windows

1. Open <https://github.com/conflab-app/conflab/releases> in your browser.
2. Under the newest release, download `Conflab-Setup-<version>.exe`, where `<version>` is that release's version number.
3. Run it. Windows says it does not know the publisher, because the installer is not signed: click **More info**, then **Run anyway**.
4. Start **Conflab** from the Start menu.

The installer is for 64-bit Windows and is made on a Mac. The automated tests have been run on Windows Server, not on an ordinary Windows 11 PC. If something goes wrong, say what you saw.

The newest installer on the releases page can be older than the code on the default branch: a release is made by hand, not for every change. Its version number tells you which one you have. To try the newest code before there is an installer for it, build the app yourself (below).

### Install it on a Mac

The app to download is for Macs with an Apple chip (M1 or later). On a Mac with an Intel chip, build it yourself (below).

1. Open <https://github.com/conflab-app/conflab/releases> in your browser.
2. Under the newest release, download `Conflab-<version>-mac-arm64.zip` and open it. Move **Conflab** to Applications.
3. Open **Conflab**. macOS refuses it the first time, because the app is not signed with an Apple certificate. Close that message, go to System Settings > Privacy & Security, scroll down, and click **Open Anyway** next to Conflab.

### Build it on a Mac

You need this only on a Mac with an Intel chip, or if you do not want the ready-made app.

1. Open a terminal and go to your copy of Conflab.
2. Run:
   ```
   cd desktop
   npm install
   npm run dist:mac
   ```
3. Open `desktop/dist/mac-arm64/Conflab.app` (on an Intel Mac: `desktop/dist/mac/Conflab.app`). You can drag it to Applications.

The app is not signed with an Apple certificate, so on another Mac macOS refuses it until that person allows it, as in "Install it on a Mac". It works only on Macs with the same kind of chip.

### Build it yourself on Windows

You only need this if you do not want the ready-made installer.

1. Open PowerShell and go to your copy of Conflab.
2. Run:
   ```
   cd desktop
   npm install
   npm run dist:win
   ```
3. Run the installer `desktop\dist\Conflab Setup 0.6.1.exe`. Windows says it does not know the publisher: click **More info**, then **Run anyway**.

If the build stops with "Cannot create symbolic link", turn on **Developer Mode** in the Windows settings (or run PowerShell as administrator) and build again.

### Use it

1. Open Conflab. The first window checks Git, Claude Code with its sign-in, and ChatGPT. When Git and one of the two AIs are ready it says "This computer is ready". If not, each line says what is wrong and gives one way to fix it: **Open the install page**, or a command with **Copy**. **Check again** repeats the check.
2. Click **Open a project folder…** (this works whatever the check says) and choose your copy of the shared project. Folders you opened before are listed under **Recent**.
3. The page opens in a window. From here everything works as in section 5.

Good to know:

- You can open more than one project. Each one gets its own window (File ▸ Open Project…).
- Closing a project's window stops Conflab for that project, and any Claude run it started. Quitting the app does the same for all of them.
- If something is wrong with the folder (it is not a git project, it has no `origin`), the welcome window says so.
- Conflab runs once per project folder. Opening a project that already has a window shows that window. The app and the `conflab` command cannot both be open for the same folder: if the command is running for it, the welcome window says so. Close the command first (Ctrl+C in its terminal).
- If a window says **Conflab stopped**, click **Start again**.
- To get a newer version: on Windows, download the newer installer and run it. On a Mac, download the newer app and put it in the place of the old one. If you built the app yourself, run `git pull` in your copy of Conflab, then build again.

### Alerts

While you look at another program, the app tells you when someone passes you control, asks you for it, asks you to check something, or answers a check you asked for. It shows a notification of your computer with the person's name, and nothing from the conversation: not the session's name either, as that is often the first line of a message. The Dock icon jumps on a Mac, and the taskbar button flashes on Windows. Click the notification to open the project's window. Your computer may ask first, or have notifications switched off for Conflab in its own settings.

To turn them off, untick **Alert me when it is my turn**, in the **Conflab** menu on a Mac or the **Help** menu on Windows. The `conflab` command, which shows the page in your browser, has no alerts.

### Updates

When a newer version exists, the first window says so, for example "Conflab 0.3.1 is available", and so does the page, at the bottom of the sidebar or under **Account** in a narrow window. **See what is new** opens its page on GitHub. **Dismiss** hides the line for that version. Nothing is downloaded or installed by itself.

- **What it asks:** when the app starts, it asks GitHub for the newest releases of `conflab-app/conflab`, at most once in 24 hours. If GitHub does not answer, it tries again after an hour. The `conflab` command never asks, nor does an app run from source.
- **What that reveals:** your internet address, as any request does, and your Conflab version. It names no account and no project.
- **To turn it off:** untick **Check for updates automatically**, in the **Conflab** menu on a Mac or the **Help** menu on Windows. Then nothing is asked and no line is shown.

### For developers

- Unit tests, no install needed: `node desktop/test/run.mjs`
- Run the app from source: `cd desktop`, `npm install`, `npm start`. To open a folder straight away: `npm start -- --open <folder>`.
- The smoke test starts the real app with a temporary project and the stand-in Claude: `npm run test:smoke` (on Linux: `xvfb-run -a npm run test:smoke`).
- The Windows installer on the releases page is made on a Mac: `npm run dist:win` works there too (electron-builder 26, no Wine needed).
- `npm run pack` makes the app without an installer, in `desktop/dist/`. To run the smoke test on it, set `CONFLAB_APP_EXE` to the program inside.
- Run the tests on your own computer: `npm test` for Conflab and `node desktop/test/run.mjs` for the desktop app. GitHub's automatic test runs are switched off for this project. The list under "Left to try by hand on a Mac" below is done by hand.

| File | What it does |
|---|---|
| `desktop/main.mjs` | The app itself: windows, menus, opening and closing projects. |
| `desktop/host.mjs` | Runs Conflab for one project, in its own process. |
| `desktop/check-host.mjs`, `desktop/lib/check.mjs` | Run the check of this computer in its own process. |
| `desktop/lib/chatgpt.mjs` | The sign-in with ChatGPT, kept in the app and asked for by each project. |
| `desktop/lib/updates.mjs` | When to ask for a newer version, and what the line shows. |
| `desktop/lib/alerts.mjs` | The notification when it is your turn, and its on and off. |
| `desktop/lib/shell-path.mjs` | Finds the PATH your terminal has, so git and Claude Code are found on a Mac. |
| `desktop/lib/hosts.mjs` | Starts and stops one host process. |
| `desktop/lib/policy.mjs` | What a project window may load; which links go to the browser. |
| `desktop/lib/recent.mjs` | The list of recent folders. |
| `desktop/lib/folders.mjs` | Which folder a start of the app asks for; when two folders are the same one. |
| `desktop/lib/menu.mjs` | The menus. |
| `desktop/welcome/` | The welcome window and the "Conflab stopped" page. |
| `desktop/test/` | The tests. |

### Left to try by hand on a Mac

None of this can be checked without a Mac. Tick each one off after trying it:

- [ ] `cd desktop && npm install && npm run dist:mac` builds, and `dist/mac-arm64/Conflab.app` opens from the Finder with no "damaged" or "unidentified developer" message.
- [ ] The Dock icon is the Conflab icon.
- [ ] Opening a real project works: git and Claude Code are found, and the bottom left of the page says **Subscription active**.
- [ ] A prompt goes to Claude and the reply comes back.
- [ ] Cmd+C and Cmd+V work in the prompt box. Cmd+O opens a folder, Cmd+W closes the window, Cmd+Q quits.
- [ ] Quitting while Claude is working stops Claude: afterwards `ps aux | grep claude` shows no run left.
- [ ] Switching the Mac between light and dark changes the app with it.
- [ ] With all windows closed, clicking the Dock icon brings the welcome window back.
