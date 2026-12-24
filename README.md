<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/logo-dark.svg">
    <img src="public/logo-light.svg" alt="Conflab" width="194">
  </picture>
</p>

# Conflab

Conflab lets two or three people build one project together, each on their own computer with their own Claude or ChatGPT account.
Everyone sees one shared conversation. One person at a time prompts the AI, then passes control on.
The next person has the same files, the same conversation and the list of what was decided.

![A session in Conflab: Mia passed control to Leo, whose Claude answered. The list on the right shows what was decided](assets/session.png)

## Who it is for

Conflab does not replace branches or pull requests. It works one level below them.
Git helps people work apart and join their work up later. In Conflab you build up one branch together, each with your own AI.
When the work is ready, that branch goes through a pull request like any other ([section 9](docs/manual.md#9-bringing-a-sessions-work-into-the-main-version) of the manual).

It is made for two or three people.

## What it is not for

- Larger groups, or typing at the same moment.
- Secrets. What you write is shared.
- Working with people you do not trust: their changes to the project can run on your computer ([section 7](docs/manual.md#7-what-claude-may-do)).

## What each person needs

- [Git](https://git-scm.com/downloads) 2.29 or later.
- [Claude Code](https://code.claude.com/docs/en/setup), signed in with a paid Claude plan or an API account. Or, on a Mac, the [ChatGPT app](https://chatgpt.com/download) with a paid plan. On Windows, ChatGPT is [being tried out](docs/manual.md#chatgpt-on-windows).
- Their own copy of the same GitHub project, made with `git clone`, and the right to change it.

## Your first session

**On a Mac with an Apple chip** (Intel: [section 12](docs/manual.md#12-the-desktop-app))

1. Download the `.zip` from the [releases page](https://github.com/conflab-app/conflab/releases), open it, and move Conflab to Applications.
2. Open Conflab. macOS refuses the first time. Go to System Settings > Privacy & Security and click **Open Anyway**.
3. Click **Open a project folder…** and choose your copy. Click **Start a session** and write what you want.

**On Windows**

1. Download the `.exe` from the [releases page](https://github.com/conflab-app/conflab/releases) and run it. Click **More info**, then **Run anyway**.
2. Open Conflab from the Start menu. It says whether Git and Claude Code are ready.
3. Click **Open a project folder…** and choose your copy. Click **Start a session** and write what you want.

The others open their own copy and choose your session in the list on the left.

Web pages, mock-ups and pictures that the AI makes open beside the chat. You can circle what you mean and leave a note on it. A website project can also run there, on your own computer ([the manual](docs/manual.md#look-at-what-the-ai-made) says how).

## What is shared, and with whom

- Your prompts, the AI's answers and steps, the end of what its commands printed, the decisions and the changed files go to the project on GitHub.
- Everyone who can open that project can read them. If it is public, that is anyone on the internet, also after the session ends.
- A new file that the AI did not say it made is shared only if you choose so. But a file the project already has, changed by hand while one of the AI's commands runs, goes out with the turn.
- Conflab blanks what looks like a password, but it cannot catch everything, and it leaves your prompts as you typed them.
- Your sign-in, how you pay and what it costs stay on your computer.

## What was not tried yet

- The app on an ordinary Windows 11 PC. It was tested on a rented Windows Server.
- A whole session between a person on Claude and a person on ChatGPT, both with real accounts.
- The newer parts, such as the decisions list, by two real people together. Only scripts tested that.

## The manual

Everything else is in [the manual](docs/manual.md): every button, what each message means, the `conflab` command, and notes for developers.

## Help, ideas and support

- Something broke, or could be better: [open an issue](https://github.com/conflab-app/conflab/issues). Do not paste private chats or keys into it.
- You found a security problem: [report it in private](SECURITY.md).
- You want to change the code: [how to contribute](CONTRIBUTING.md).
- You like Conflab: [buy me a coffee on Ko-fi](https://ko-fi.com/theaccidentaldev). It is optional. Conflab stays free.

## Licence

Conflab is free to use, change and pass on, under the [MIT licence](LICENSE).
The typeface, DM Sans, comes with [its own open licence](public/dm-sans-licence.txt).

Conflab is an independent project. It is not made or endorsed by OpenAI or Anthropic.
