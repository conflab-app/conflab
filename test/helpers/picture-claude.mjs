// The stand-in for Claude behind assets/session.png (test/readme-picture.mjs): two prompts and their answers,
// word for word. Any other prompt ends it with an error.
import fs from 'node:fs';
import path from 'node:path';

const ANSWERS = [{
  to: 'Put the opening hours on the front page.',
  file: 'index.html',
  text: '<h1>Village fair</h1>\n<p>Saturday 10:00 to 18:00, Sunday 11:00 to 16:00</p>\n<img src="map.svg" alt="Map">\n',
  says: 'The opening hours are on the front page now, right under the title and above the map. '
    + 'I wrote them as text, not as a picture, so they can be read aloud and copied.',
  decided: ['DECIDED: Opening hours stand above the map | WHY: Most visitors look for them first',
    'RULED OUT: A window that pops up with the hours | WHY: It covers the page on a phone'],
  summary: 'Put the opening hours on the front page',
}, {
  to: 'Add a page for the people who want a stall.',
  file: 'stalls.html',
  text: '<h1>Your stall</h1>\n<p>Tell us your name and what you sell before 1 May.</p>\n',
  says: 'There is a page for stall holders now. It asks for a name and what they sell, and says that the last day is 1 May.',
  decided: ['DECIDED: Stalls can be booked until 1 May | WHY: The plan of the field is printed after that'],
  summary: 'Added a page for stall holders',
}];

const print = (event) => process.stdout.write(`${JSON.stringify({ session_id: 'picture', ...event })}\n`);
const message = (type, content) => print({ type, parent_tool_use_id: null, message: { role: type, content: [content] } });

if (process.argv[2] === 'auth') console.log('{"authMethod":"claude.ai"}');
else {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  // The conversation so far comes before the new prompt, so the prompt is the last of the two in it.
  const answer = ANSWERS.findLast((a) => input.includes(a.to));
  const file = path.resolve(answer.file);
  print({ type: 'system', subtype: 'init', cwd: process.cwd(), apiKeySource: 'none', tools: [], mcp_servers: [] });
  fs.writeFileSync(file, answer.text);
  message('assistant', { type: 'tool_use', id: 'write', name: 'Write', input: { file_path: file } });
  message('user', { type: 'tool_result', tool_use_id: 'write', content: '', is_error: false });
  const result = [answer.says, ...answer.decided, `SUMMARY: ${answer.summary}`].join('\n');
  message('assistant', { type: 'text', text: result });
  print({ type: 'result', subtype: 'success', is_error: false, result, permission_denials: [] });
}
