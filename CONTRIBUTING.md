# Contributing

Thank you for wanting to help. One person makes Conflab in their spare time, so answers can take some days.

- **Something broke:** open an issue. Say what you did, what you saw, your Conflab version, and whether you use Windows or a Mac. Leave out keys and private chats.
- **An idea:** open an issue before you write code, so that no work is wasted. Conflab is for two or three people who build one branch together, and stays small.
- **A change:** open a pull request with one change, and a test for it.

## Work on the code

You need Git 2.29 and Node.js 20 or later (22.12 for the desktop app). Conflab itself needs no packages.

```
npm test
node desktop/test/run.mjs
```

The tests use a stand-in for Claude and ChatGPT: they need no account and cost nothing. The parts of the code are listed in the [manual](docs/manual.md#11-for-developers).

Your change is published under the [MIT licence](LICENSE).
