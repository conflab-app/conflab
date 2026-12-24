// What Karl (on this Mac) and Sam (on the other computer) do, and what is checked. run.mjs calls it.
import { hardFiles, TRAPS } from './files.mjs';
import { pause } from './link.mjs';

const WAIT = 45000;

// ChatGPT is off on Windows until the computer was checked. page: an app there, with a stored sign-in that cannot be read, so that ending it
// asks OpenAI nothing. gone(): whether that sign-in is no longer on the disk.
export async function refusedOnWindows(page, gone) {
  await page.locator('#ai-hint').getByText('ChatGPT: being tried out on Windows').waitFor();
  const kept = page.getByText('A ChatGPT sign-in is still stored on this computer.', { exact: true });
  await kept.waitFor();
  // In the app the question is a window of Windows itself, which cannot be answered from here.
  await page.evaluate(() => { const asked = window.confirm; window.confirm = () => { window.confirm = asked; return true; }; });
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByText('Your sign-in is deleted on this computer').waitFor();
  if (!await gone()) throw new Error('the page says so, but it is still on the disk');
  await page.getByRole('button', { name: 'Got it', exact: true }).click();
  await kept.waitFor({ state: 'hidden' });
}

export async function steps({ report, karl, ask, links, other, about, address, chromium }) {
  const { check } = report;
  const pages = {};
  const both = (what) => report.both(what, pages);

  // ---- the two apps ----------------------------------------------------------------------

  const watched = (page) => {
    page.setDefaultTimeout(WAIT);
    page.on('pageerror', (err) => report.note(`An error on a page: ${err.message}`));
    return page;
  };
  async function projectPage(all) {
    for (const end = Date.now() + WAIT * 2; Date.now() < end; await pause(100)) {
      const page = all().find((p) => p.url().startsWith('http://127.0.0.1:'));
      if (page) return watched(page);
    }
    throw new Error('the app shows no project');
  }
  async function openKarl() {
    const app = await karl.open();
    pages.mac = await projectPage(() => app.windows());
  }
  let browser = null;
  async function openSam() {
    await ask('POST', 'open', {}, 120000);
    browser = await chromium.connectOverCDP(`http://127.0.0.1:${links.ports.app}`, { timeout: WAIT });
    pages[other] = await projectPage(() => browser.contexts().flatMap((c) => c.pages()));
  }

  // ---- what a person does ----------------------------------------------------------------

  const [K, S] = ['mac', other];
  const nameOf = { [K]: 'Karl', [S]: 'Sam' };
  const across = { [K]: S, [S]: K };
  const button = (side, name) => pages[side].getByRole('button', { name, exact: true }).first();
  const box = (side) => pages[side].getByRole('textbox', { name: 'Your next prompt' });
  const chat = (side, text) => pages[side].locator('#stream').getByText(text).filter({ visible: true }).first();
  const inStep = (side, ms = WAIT) => pages[side].locator('#status', { hasText: 'Your copy is on' }).waitFor({ timeout: ms });

  async function send(side, text) {
    await box(side).fill(text);
    await button(side, 'Send to Claude').click();
  }
  // From the click on one side until fn(other side) has it. Both clocks are this Mac's.
  async function timed(what, side, act, seen) {
    const there = seen(across[side]);
    there.catch(() => {});
    const began = Date.now();
    await act();
    await there;
    report.time(`${what}, ${nameOf[side]} to ${nameOf[across[side]]}`, Date.now() - began);
  }
  async function pass(side) {
    await button(side, `Pass to ${nameOf[across[side]]}`).click();
    await timed('control passed', side, () => button(side, `Pass control to ${nameOf[across[side]]}`).click(),
      (there) => box(there).waitFor());
    await inStep(across[side]);
  }
  async function start(title) {
    const first = pages[K].getByRole('textbox', { name: /^First message to/ });
    if (!await first.isVisible()) await pages[K].locator('#side-start .start-btn').click();
    await first.fill(`${title}\nSay hello.`);
    await pages[K].getByRole('button', { name: 'Start', exact: true }).click();
    await chat(K, 'Done: Say hello.').waitFor();
    await inStep(K);
  }
  async function join(title) {
    await pages[S].locator('#sessions').getByText(title, { exact: true }).click();
    await pages[S].getByRole('heading', { name: title, exact: true }).waitFor();
    await chat(S, 'Done: Say hello.').waitFor();
    await inStep(S);
  }

  // ---- the list of decisions -------------------------------------------------------------

  const list = (side) => pages[side].locator('#decisions');
  const entry = (side, text) => list(side).getByText(text, { exact: true }).filter({ visible: true }).first();
  const replaced = (side, line) => list(side).locator('.dec-replaces').filter({ hasText: line, visible: true }).first().waitFor();
  const count = (side, n) => pages[side].locator('#dec-btn', { hasText: new RegExp(`^Decisions ${n}$`) }).waitFor();
  const openLists = () => Promise.all([K, S].map(async (side) => {
    if (!await list(side).isVisible()) await pages[side].locator('#dec-btn').click();
    await list(side).waitFor();
  }));
  const closeLists = () => Promise.all([K, S].map((side) => list(side).getByRole('button', { name: 'Close Decisions' }).click()));
  async function ruleOut(side, text) {
    await list(side).getByRole('button', { name: 'Add a decision', exact: true }).click();
    const form = list(side).getByRole('form', { name: 'Add a decision' });
    await form.getByRole('radio', { name: 'Ruled out' }).check();
    await form.getByRole('textbox', { name: 'What was ruled out' }).fill(text);
    await timed('a decision by hand', side, () => form.getByRole('button', { name: 'Add', exact: true }).click(), (at) => entry(at, text).waitFor());
  }

  // ---- the files -------------------------------------------------------------------------

  const files = async (side) => (side === K ? karl.files() : ask('GET', 'files'));
  // Git on Windows may be set to change line endings on the way (core.autocrlf), which is no fault of Conflab.
  const oneEnding = (bytes) => bytes.toString('latin1').replaceAll('\r\n', '\n');
  async function arrived(side, wanted) {
    let wrong = [];
    let changed = [];
    for (const end = Date.now() + WAIT; Date.now() < end; await pause(500)) {
      const have = new Map((await files(side)).map((f) => [f.name, Buffer.from(f.bytes, 'base64')]));
      wrong = [];
      changed = [];
      for (const { name, bytes } of wanted) {
        const there = have.get(name);
        if (there?.equals(bytes)) continue;
        const ending = there && about.autocrlf === 'true' && !bytes.includes(0) && oneEnding(there) === oneEnding(bytes);
        (ending ? changed : wrong).push(`${name.length > 60 ? `…${name.slice(-40)}` : name}${there ? '' : ' (not there)'}`);
      }
      if (!wrong.length) break;
    }
    if (wrong.length) throw new Error(`not the same: ${wrong.join(', ')}`);
    const same = `${wanted.length - changed.length} of ${wanted.length} byte for byte`;
    return changed.length ? `${same}. NOT the same bytes, only the same lines: ${changed.join(', ')} (Git's own setting core.autocrlf there changes line endings)` : same;
  }

  // ---- the test --------------------------------------------------------------------------

  await check('both open the practice project', async () => {
    await Promise.all([karl.clone(address), ask('POST', 'clone')]);
    await Promise.all([openKarl(), openSam()]);
    await Promise.all([K, S].map((side) => pages[side].getByText('Subscription active').first().waitFor()));
  });
  await both('open');
  if (other === 'windows') {
    const { png } = await ask('GET', 'screen').catch(() => ({ png: null }));
    if (png) await report.keep('whole-screen-windows.png', Buffer.from(png, 'base64'));
    else report.note('No picture of the whole Windows screen: there may be no desktop.');
  }

  if (other === 'windows') {
    await check('ChatGPT is refused on Windows, in one sentence, and a sign-in from before can be ended there', () => (
      refusedOnWindows(pages[S], async () => !(await ask('GET', 'sign-in')).there)));
    await report.both('chatgpt-refused', { [S]: pages[S] });
  } else report.skip('ChatGPT is refused on Windows', 'no side is on Windows');

  const TITLE = 'Practice together';
  await check('Karl starts a session, and Sam sees it in the list', () => timed('a new session in the list', K, () => start(TITLE),
    (there) => pages[there].locator('#sessions').getByText(TITLE, { exact: true }).waitFor()));
  await both('started');
  report.skip('a prompt to ChatGPT', 'the built app sends one only after a real sign-in at OpenAI, so both use the stand-in for Claude');
  report.skip('an invitation', 'this version has none: Sam picks the session from the list');
  await check('Sam joins, and each sees the other', async () => {
    await join(TITLE);
    // In a small window the page names the people and leaves the number out.
    await pages[K].locator('#stack[aria-label^="2 people"]').waitFor({ state: 'attached' });
    await pages[S].locator('#stack[aria-label^="2 people"]').waitFor({ state: 'attached' });
  });
  await both('joined');

  // A prompt whose work is seen before its answer. words: its first and its last line.
  async function prompt(side, words, [note, seconds], more = '') {
    const there = across[side];
    const done = (at) => chat(at, `Done: ${words}`).waitFor({ timeout: WAIT + seconds * 1000 });
    await check(`${nameOf[side]}'s prompt is seen by ${nameOf[there]}, live`, async () => {
      const sent = Date.now();
      await timed('a prompt', side, () => send(side, `${words}\n[[say ${note}]]\n[[sleep ${seconds * 1000}]]${more}\n${words}`), (at) => chat(at, words).waitFor());
      // The note itself, not the prompt that asks for it. It is in the folded part under "Claude is working…".
      await pages[there].locator('#stream').getByText(note, { exact: true }).first().waitFor({ state: 'attached' });
      report.time(`a note of the AI, after the prompt, to ${nameOf[there]}`, Date.now() - sent);
      if (await chat(there, `Done: ${words}`).isVisible()) throw new Error('the note came only with the answer');
    });
    await both(`${nameOf[side].toLowerCase()}-prompt-live`);
    await check(`${nameOf[side]}'s answer arrives at ${nameOf[there]}`, async () => {
      await done(side);
      const began = Date.now();
      await done(there);
      report.time(`an answer, after ${nameOf[side]} has it, to ${nameOf[there]}`, Date.now() - began);
      await Promise.all([inStep(side), inStep(there)]);
    });
  }
  await prompt(K, 'Add a page about birds.', ['Looking at the project first', 12], '\n[[write birds.md Birds]]');
  await both('karl-answer');

  const hasList = await pages[K].locator('#decisions').count() > 0;

  // The hard files, in both directions.
  const hard = async (side, folder) => {
    await check(`files ${nameOf[side]}'s Claude writes arrive at ${nameOf[across[side]]}`, async () => {
      await send(side, `Add the ${folder} files.\n[[hard files ${folder}]]`);
      await chat(across[side], `Done: [[hard files ${folder}]]`).waitFor();
      await inStep(across[side]);
      return arrived(across[side], hardFiles(folder));
    });
  };
  await hard(K, 'first');
  await check('a script Karl\'s Claude writes starts on Sam\'s computer, with Git\'s bash', async () => {
    const { code, said } = await ask('POST', 'script', { name: 'first/run.sh' });
    if (code === 0 && said.trim() === 'hello') return '';
    return { fault: `it does not: "${said.trim()}" (${code})${about.autocrlf === 'true' ? ', as Git\'s own setting core.autocrlf there changed its line endings' : ''}` };
  });
  await check('Karl passes control to Sam', () => pass(K));
  await both('passed-to-sam');
  await hard(S, 'second');
  await check('a script stays executable, also after Sam changed it', async () => {
    await send(S, 'Change the script.\n[[write first/run.sh #!/bin/sh\necho changed\n]]\nScript changed.');
    await chat(K, 'Done: Script changed.').waitFor();
    await inStep(K);
    const script = karl.files().find((f) => f.name === 'first/run.sh');
    if (!Buffer.from(script.bytes, 'base64').toString().includes('changed')) throw new Error('the change did not arrive');
    if (!script.executable) throw new Error('it is no longer executable on the Mac');
    if (Buffer.from(script.bytes, 'base64').includes('\r')) throw new Error('it has the line endings of Windows');
    if (other === 'windows' && !karl.files().find((f) => f.name === 'second/run.sh').executable) return 'one written on Windows arrives without the mark: Windows has none';
  });
  await both('files');
  await prompt(S, 'Add a page about trees.', ['Reading the page about birds', 8], '\n[[write trees.md Trees]]');
  await check('Sam passes control back', () => pass(S));

  await check('Sam asks for control while Karl\'s Claude works', async () => {
    await send(K, 'Work for a while.\n[[say Still at it]]\n[[sleep 15000]]\nThat was long.');
    await chat(S, 'Work for a while.').waitFor();
    await timed('a request for control', S, () => button(S, 'Request control').click(), (there) => pages[there].getByText('Sam is asking for control').first().waitFor());
  });
  await both('asked-while-working');
  await check('the work goes on to its end, and Karl passes', async () => {
    await chat(S, 'Done: That was long.').waitFor({ timeout: 60000 });
    await inStep(K);
    await pass(K);
  });

  await check('Sam stops Claude, and both see it', async () => {
    await send(S, 'Something long.\n[[sleep 60000]]\nNever said.');
    await chat(K, 'Something long.').waitFor();
    await button(S, 'Stop').click();
    await chat(S, 'You stopped Claude').waitFor();
    await chat(K, 'Sam stopped Claude').waitFor();
    await box(S).waitFor();
  });
  await both('stopped');

  await check('Sam\'s app is closed in the middle of a turn, and Karl is told', async () => {
    await send(S, 'Long again.\n[[sleep 60000]]\nNever said either.');
    await chat(K, 'Long again.').waitFor();
    await timed('the end of a turn whose app was closed', S, () => ask('POST', 'quit'),
      (there) => pages[there].waitForFunction(() => document.querySelector('#stream').innerText.split('Sam stopped Claude').length > 2));
  });
  await report.both('app-closed', { [K]: pages[K] });
  await check('Sam opens it again, and goes on in the same session', async () => {
    await openSam();
    await pages[S].getByRole('heading', { name: TITLE, exact: true }).waitFor();
    await inStep(S);
    await send(S, 'I am back.');
    await chat(K, 'Done: I am back.').waitFor();
  });
  await both('opened-again');
  await check('Sam passes control to Karl', () => pass(S));

  await check('Karl\'s network is gone for 20 seconds in the middle of a turn, and nothing is lost', async () => {
    await send(K, 'Written without a network.\n[[write offline.md Offline]]\n[[sleep 6000]]\nWritten all the same.');
    await chat(S, 'Written without a network.').waitFor();
    await links.project.close();
    const began = Date.now();
    await pages[K].locator('#status', { hasText: 'Cannot reach GitHub' }).waitFor();
    await both('no-network');
    await pause(Math.max(0, 20000 - (Date.now() - began)));
    await links.project.open();
    const back = Date.now();
    await chat(S, 'Done: Written all the same.').waitFor({ timeout: 90000 });
    report.time('an answer held up by the network, after it is back', Date.now() - back);
    await Promise.all([inStep(K), inStep(S)]);
    return arrived(S, [{ name: 'offline.md', bytes: Buffer.from('Offline') }]);
  });
  await both('network-back');

  // Decisions. Karl is in control; the list is everybody's.
  if (!hasList) report.skip('decisions', 'this version has none');
  else {
    await check('what Karl\'s Claude decided is in the list of both', async () => {
      await openLists();
      await timed('a decision of the AI, with its whole turn', K,
        () => send(K, 'Which birds first?\n[[decide DECIDED: Swallows come first | WHY: They are back in April]]\nSettled.'), (at) => entry(at, 'Swallows come first').waitFor());
      await Promise.all([K, S].map(async (side) => { await entry(side, 'They are back in April').waitFor(); await count(side, 1); }));
      await inStep(K);
    });
    await check('Sam, who is not in control, adds one by hand, and Karl has it', async () => {
      await ruleOut(S, 'No page about penguins');
      await Promise.all([K, S].map((side) => count(side, 2)));
    });
    await both('decisions');
    await check('Karl takes one out, and brings it back', async () => {
      await list(K).getByRole('button', { name: 'Remove: No page about penguins' }).click();
      await Promise.all([K, S].map((side) => count(side, 1)));
      await list(K).getByRole('button', { name: 'Undo: No page about penguins' }).click();
      await Promise.all([K, S].map((side) => count(side, 2)));
    });
    await check('Sam\'s Claude replaces what Karl\'s decided, and both pages say what it replaced', async () => {
      await pass(K);
      await send(S, 'Owls or swallows?\n[[decide DECIDED (REPLACES 1): Owls come first | WHY: They are here in winter]]\nOwls it is.');
      await Promise.all([K, S].map(async (side) => {
        await entry(side, 'Owls come first').waitFor();
        await replaced(side, `Replaces ${side === K ? 'your' : 'Karl\'s'} Claude: Swallows come first`);
        await count(side, 2);
      }));
      await Promise.all([inStep(K), inStep(S)]);
    });
    await check('Karl replaces by hand what Sam ruled out, without control, and both pages say so', async () => {
      await list(K).getByRole('button', { name: 'Edit: No page about penguins' }).click();
      const form = list(K).getByRole('form', { name: 'Change this decision' });
      await form.getByRole('textbox', { name: 'What was ruled out' }).fill('No birds that cannot fly');
      await form.getByRole('checkbox', { name: /^Keep the old one below/ }).check();
      await form.getByRole('button', { name: 'Replace', exact: true }).click();
      await Promise.all([K, S].map(async (side) => {
        await entry(side, 'No birds that cannot fly').waitFor();
        await replaced(side, `Replaces ${side === S ? 'you' : 'Sam'}: Ruled out: No page about penguins`);
        await count(side, 2);
      }));
    });
    await both('decisions-replaced');
    await check('Sam passes control back, with the list open', () => pass(S));
    await closeLists();   // out of the way of the pictures that follow
  }

  await check('the Project screen on both', async () => {
    await Promise.all([K, S].map(async (side) => {
      await button(side, 'Project').click();
      await pages[side].locator('.pv-name').first().waitFor();
      await pages[side].locator('#pv-rows').getByText(/Karl|Sam/).first().waitFor();
    }));
  });
  await both('project-screen');

  // Names that not every computer can have, from a third one: whether both can go on, with nothing of the
  // difference in what they share, and if not, whether the button the page offers helps.
  const shares = async (side, branch, name) => {
    await send(side, `Go on, ${nameOf[side]}.\n[[write ${name} ${nameOf[side]}]]\nWent on as ${nameOf[side]}.`);
    await chat(across[side], `Done: Went on as ${nameOf[side]}.`).waitFor();
    await Promise.all([inStep(K), inStep(S)]);
    await karl.git('fetch', '--quiet', 'origin', branch);
    const changed = (await karl.git('show', '--format=', '--name-status', '--no-renames', 'FETCH_HEAD')).trim().replace(/\s+/g, ' ');
    if (changed !== `A ${name}`) throw new Error(`${nameOf[side]}'s turn shared more than its own file: ${changed}`);
  };
  for (const { kind, title, known, stops = null } of TRAPS) {
    await check(`from a third computer: ${title.toLowerCase()}`, async () => {
      for (const list of [['checkout', '--quiet', '--force', 'main'], ['clean', '-ffdxq']]) await Promise.all([karl.git(...list), ask('POST', 'git', { list })]);
      await start(title);
      await join(title);
      const branch = (await karl.git('symbolic-ref', '--short', 'HEAD')).trim();
      let { sha } = await ask('POST', 'trap', { kind, branch });
      const fine = (side, ms) => pages[side].locator('#status', { hasText: `Your copy is on ${sha.slice(0, 7)}` }).waitFor({ timeout: ms }).then(() => true, () => false);
      const banner = async (side) => (await pages[side].locator('#banner').innerText()).replace(/\s+/g, ' ').trim();
      await Promise.all([K, S].map((side) => pages[side].locator('#stream').getByText('Changes came in from outside').first().waitFor()));
      if (stops) {
        const heads = () => Promise.all([karl.git('rev-parse', 'HEAD'), ask('POST', 'git', { list: ['rev-parse', 'HEAD'] }).then((a) => a.text)]).then((a) => a.join(' '));
        await Promise.all([K, S].map((side) => pages[side].locator('#banner').getByText(stops).waitFor()));
        await both(`trap-${kind}-stops`);
        const at = await heads();
        for (const side of [K, S]) {
          await box(side).fill('Go on.');
          if (await button(side, 'Send to Claude').isEnabled()) throw new Error(`${nameOf[side]} can send a prompt`);
          await box(side).fill('');
          await button(side, `Pass to ${nameOf[across[side]]}`).click();
          await button(side, `Pass control to ${nameOf[across[side]]}`).click();
          await box(across[side]).waitFor();
        }
        if (hasList) {
          await openLists();
          await ruleOut(S, 'No two names for one file');
          await both(`trap-${kind}-decided`);
          await closeLists();
        }
        if (await heads() !== at) throw new Error('a folder was changed');
        ({ sha } = await ask('POST', 'trap', { kind, branch, mend: true }));
      }
      const before = await Promise.all([K, S].map((side) => fine(side, stops ? 30000 : 10000)));
      await both(`trap-${kind}`);
      const stuck = [K, S].filter((_side, i) => !before[i]);
      if (!stuck.length) {
        for (const side of [K, S]) {
          const words = await banner(side);
          if (words) throw new Error(`${nameOf[side]}'s page says: "${words}"`);
        }
        // Sam's own git, without Conflab's settings, must not take a file for deleted that it cannot reach.
        const own = (await ask('POST', 'git', { list: ['status', '--porcelain'] })).text;
        if (/^.?D/m.test(own)) throw new Error(`Sam's own git takes a file for deleted: ${own.trim().slice(0, 200)}`);
        await shares(K, branch, 'karl.md');
        await pass(K);
        await shares(S, branch, 'sam.md');
        return `both go on, and each turn shares its own file only${stops ? ', once the third computer renamed one; until then both pages said so, control could be passed and the list of decisions changed' : ''}`;
      }
      const said = await Promise.all(stuck.map(async (side) => {
        const words = await banner(side);
        const aside = button(side, 'Set my changes aside and catch up');
        if (!await aside.isVisible()) return `${nameOf[side]} is stuck: "${words}"`;
        await aside.click();
        const helped = await fine(side, 15000);
        return `${nameOf[side]} is stuck: "${words}" Set aside ${helped ? 'helps' : 'does not help'}.`;
      }));
      await both(`trap-${kind}-set-aside`);
      if (!known) throw new Error(said.join(' '));
      return { fault: said.join(' ') };
    });
  }

  await check('both apps end', async () => {
    await Promise.all([karl.quit(), ask('POST', 'quit')]);
    await browser.close().catch(() => {});
  });
}
