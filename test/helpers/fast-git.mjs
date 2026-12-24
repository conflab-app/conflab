// Imported by the test files that start very many git commands: on a Mac they find Apple's real git
// before the /usr/bin/git that only starts it. The files that test how git is found, or that git here
// works at all (check, git, sandbox, codex, contain), leave PATH as it is.
import { REAL_GIT, realGitFolder, withRealGit } from './git-path.mjs';

if (process.env.PATH) process.env.PATH = withRealGit(process.env.PATH, process.env[REAL_GIT] ?? realGitFolder());
