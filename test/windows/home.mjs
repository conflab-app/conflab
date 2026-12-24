// Conflab's tests on your own Windows computer, beside your work:
//
//   node test/windows/home.mjs
//
// Ctrl+C stops it; the same command goes on from there. --again runs everything anew. Names of test files, as
// "engine-stop codesync", run only those. At the end there is one file to send, conflab-result.txt.
// What it does and what it never touches: at-home.mjs. (--anywhere: not on Windows, to work on this itself.)
if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error(`This needs Node 20 or newer; here is ${process.version}. Get it from https://nodejs.org, open a new terminal and start this again.`);
  process.exitCode = 2;
} else import('./at-home.mjs').then((m) => m.main(process.argv.slice(2)));
