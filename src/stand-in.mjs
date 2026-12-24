// Stand-in for OpenAI's Responses API on 127.0.0.1, for the real Codex program: keeps what it is
// sent and answers each request with the next step of `script`: { cmd } runs a command, { js } any
// code of Codex's tool runner, { item } is any item as it is, { text } a final answer, { status } an
// HTTP error. What is asked besides the Responses API is written down in `other`. It is also the
// program's proxy: whatever Codex wants from elsewhere is written down in `outside` and refused, so
// nothing leaves this computer. For the check of a Windows computer (windows-check.mjs) and for tests.
import http from 'node:http';

export async function startResponses(script = []) {
  const requests = [];
  const other = [];
  const outside = [];
  let n = 0;
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => {
      if (!req.url.startsWith('/v1/responses')) {
        (req.url.startsWith('/') ? other : outside).push(req.url);
        res.statusCode = 404;
        res.end('{}');
        return;
      }
      requests.push({ authorization: req.headers.authorization, body: JSON.parse(body) });
      const step = script[n++] ?? { text: 'done' };
      if (step.status) {
        res.writeHead(step.status, { 'content-type': 'application/json' });
        res.end('{"error":{"message":"refused"}}');
        return;
      }
      const js = step.js ?? (step.cmd && `const r = await tools.exec_command(${JSON.stringify({ cmd: step.cmd, yield_time_ms: 20000 })}); text(r.output);`);
      const item = step.item ? { id: `item_${n}`, ...step.item } : js
        ? { type: 'custom_tool_call', id: `ct_${n}`, call_id: `call_${n}`, name: 'exec', namespace: 'functions', input: js }
        : { type: 'message', id: `msg_${n}`, role: 'assistant', content: [{ type: 'output_text', text: step.text }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (type, o) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
      send('response.created', { response: { id: `resp_${n}` } });
      send('response.output_item.done', { output_index: 0, item });
      send('response.completed', { response: { id: `resp_${n}`,
        usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } });
      res.end();
    });
  });
  server.on('connect', (req, socket) => {
    outside.push(req.url);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    requests, other, outside, baseUrl: `${origin}/v1`,
    proxyEnv: { ...Object.fromEntries(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy'].map((k) => [k, origin])),
      NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' },
    // What each step gave back, in order, as the last request carries it.
    outputs: () => (requests.at(-1)?.body.input ?? []).filter((i) => /output$/.test(i.type))
      .map((i) => (typeof i.output === 'string' ? i.output : i.output.map((x) => x.text ?? '').join('\n'))),
    close: () => { server.closeAllConnections(); server.close(); },
  };
}
