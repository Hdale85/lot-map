import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { access, cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const desktopBinary = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex';
const codex = process.env.CODEX_BIN || (await access(desktopBinary).then(() => desktopBinary, () => 'codex'));
const repo = fileURLToPath(new URL('../', import.meta.url));
const profile = await realpath(await mkdtemp(join(tmpdir(), 'lot-map-host-')));
const marketplace = join(profile, 'marketplace');
const marketDir = join(marketplace, '.agents', 'plugins');
const plugin = 'lot-map@lot-map-local';
const deadline = 20_000;
const env = {
  PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
  HOME: profile,
  CODEX_HOME: profile,
  GIT_ALLOW_PROTOCOL: 'file',
  RUST_LOG: 'error',
};

function cli(...args) {
  const result = spawnSync(codex, args, { cwd: profile, env, encoding: 'utf8', timeout: deadline });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, `Codex ${args.slice(0, 3).join(' ')} failed: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

async function withAppServer(check) {
  const child = spawn(codex, ['app-server', '--stdio'], { cwd: profile, env, stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  const requests = new Map();
  const notices = [];
  let nextId = 0;
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    const resolve = requests.get(message.id);
    if (resolve) resolve(message);
    if (message.method && !Object.hasOwn(message, 'id')) notices.push(message);
  });
  async function request(method, params) {
    const id = ++nextId;
    let timer;
    const response = new Promise((resolve, reject) => {
      requests.set(id, resolve);
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), deadline);
    });
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    try {
      const reply = await Promise.race([response, exited.then(([code, signal]) => {
        throw new Error(`Codex app-server exited during ${method} (${code ?? signal})`);
      })]);
      if (reply.error) throw new Error(`${method}: ${reply.error.message}`);
      return reply.result;
    } finally {
      clearTimeout(timer);
      requests.delete(id);
    }
  }
  try {
    await request('initialize', {
      clientInfo: { name: 'lot_map_smoke', title: 'Lot Map host smoke test', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    child.stdin.write(JSON.stringify({ method: 'initialized' }) + '\n');
    return await check(request, notices);
  } finally {
    child.kill();
    await exited;
    lines.close();
  }
}

function synthetic(pluginRoot, session, turn, event, fields) {
  const { status, stdout, stderr, error } = spawnSync('/bin/sh', [join(pluginRoot, 'collector', 'run-hook.sh')], {
    env: { ...env, PLUGIN_ROOT: pluginRoot },
    encoding: 'utf8',
    input: JSON.stringify({ session_id: session, turn_id: turn, hook_event_name: event, ...fields }),
    timeout: deadline,
  });
  if (error) throw error;
  assert.equal(status, 0);
  assert.equal(stdout + stderr, '');
}

let mockResponse;
const mock = createServer((request, response) => {
  request.resume();
  if (request.method !== 'POST' || request.url !== '/v1/responses') {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.write('data: {"type":"response.created","response":{"id":"fixture-response"}}\n\n');
  mockResponse = response;
});

async function waitFor(predicate, description) {
  const stopAt = Date.now() + deadline;
  while (!(await predicate())) {
    if (Date.now() >= stopAt) throw new Error(`Timed out waiting for ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function redeemFromChat(pluginRoot, handle, threadId) {
  return spawnSync('/bin/sh', [join(pluginRoot, 'run-node.sh'), '--disable-warning=ExperimentalWarning',
    join(pluginRoot, 'launch-ticket.mjs'), handle], {
    env: { ...env, CODEX_THREAD_ID: threadId }, encoding: 'utf8', timeout: deadline,
  });
}

async function readBrowserMap(launchUrl) {
  const url = new URL(launchUrl);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert(url.port);
  const authorization = `Bearer ${url.hash.slice(1)}`;
  const headers = { Origin: url.origin, Authorization: authorization };
  const post = (route, requestHeaders) => fetch(new URL(route, url.origin), {
    method: 'POST', headers: requestHeaders, redirect: 'error', signal: AbortSignal.timeout(deadline),
  });
  const claim = await post('/claim', headers);
  assert.equal(claim.status, 200);
  const { key } = await claim.json();
  const replay = await post('/claim', headers);
  assert.equal(replay.status, 403);
  await replay.text();
  const board = await post('/board', { ...headers, Authorization: `Bearer ${key}` });
  assert.equal(board.status, 200);
  return board.json();
}

try {
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  const loopback = `http://127.0.0.1:${mock.address().port}`;
  // Codex may check official plugin catalogs in a fresh profile. Reject those
  // calls locally, while allowing the fixture's direct loopback model request.
  Object.assign(env, { HTTP_PROXY: loopback, HTTPS_PROXY: loopback, ALL_PROXY: loopback, NO_PROXY: '127.0.0.1,localhost' });
  await writeFile(join(profile, 'config.toml'), `
model = "gpt-5"
model_provider = "lot-map-mock"
openai_base_url = "${loopback}/v1"
chatgpt_base_url = "${loopback}/"
check_for_update_on_startup = false

[analytics]
enabled = false

[model_providers.lot-map-mock]
name = "Lot Map fixture"
base_url = "${loopback}/v1"
wire_api = "responses"
supports_websockets = false
`);
  await mkdir(marketDir, { recursive: true });
  await cp(join(repo, '.agents', 'plugins', 'marketplace.json'), join(marketDir, 'marketplace.json'));
  await cp(join(repo, 'codex'), join(marketplace, 'codex'), {
    recursive: true,
    filter: (path) => !['node_modules', 'ui'].includes(basename(path)),
  });
  const version = cli('--version');
  cli('plugin', 'marketplace', 'add', marketplace);
  const install = () => {
    const result = JSON.parse(cli('plugin', 'add', plugin, '--json'));
    assert.equal(result.pluginId, plugin);
    assert(result.installedPath.startsWith(profile + sep), 'Plugin must install inside the disposable profile');
    return result.installedPath;
  };
  const pluginRoot = install();
  assert(cli('plugin', 'list', '--marketplace', 'lot-map-local').includes('lot-map'));
  console.log(`${version}: installed the local plugin in an isolated profile`);

  await withAppServer(async (request, notices) => {
    // Apply the same exact-hash trust write as the Codex /hooks review flow.
    // The endpoint targets only the test profile and only the installed fixture.
    const hookList = await request('hooks/list', { cwds: [marketplace] });
    const bundled = hookList.data.flatMap(({ hooks }) => hooks).filter(({ pluginId }) => pluginId === plugin);
    const bundledEvents = new Set(bundled.map(({ eventName }) => eventName));
    for (const expected of ['sessionStart', 'userPromptSubmit', 'preModelRequest', 'postModelRequest', 'stop', 'preToolUse']) {
      assert(bundledEvents.has(expected), `Codex must discover the bundled ${expected} hook`);
    }
    for (const { handlerType, command, sourcePath, currentHash } of bundled) {
      assert.equal(handlerType, 'command');
      assert.equal(command, '/bin/sh "$PLUGIN_ROOT/collector/run-hook.sh"');
      assert.equal(sourcePath, join(pluginRoot, 'collector', 'hooks.json'));
      assert(currentHash);
    }
    await request('config/batchWrite', {
      filePath: join(profile, 'config.toml'), reloadUserConfig: true,
      edits: [{ keyPath: 'hooks.state', mergeStrategy: 'upsert', value: Object.fromEntries(
        bundled.map(({ key, currentHash }) => [key, { trusted_hash: currentHash }]),
      ) }],
    });
    const start = () => request('thread/start', { cwd: marketplace, ephemeral: true });
    const [{ thread: first }, { thread: second }] = await Promise.all([start(), start()]);
    assert.notEqual(first.id, second.id);
    const activeHooks = await request('hooks/list', { threadId: first.id });
    const trusted = activeHooks.data.flatMap(({ hooks }) => hooks).filter(({ pluginId }) => pluginId === plugin);
    assert.equal(trusted.length, bundled.length);
    assert(trusted.every(({ trustStatus }) => trustStatus === 'trusted'));
    const discovery = await request('mcpServerStatus/list', { threadId: first.id });
    const registered = discovery.data.find(({ tools }) => Object.values(tools).some((tool) => tool.name === 'open_map'));
    assert(registered, 'Lot Map open_map must appear in native MCP discovery');
    const open = Object.values(registered.tools).find(({ name }) => name === 'open_map');
    assert.deepEqual(open._meta['openai/ui'].entrypoints, [{ type: 'thread' }]);
    const uri = open._meta.ui.resourceUri;
    assert.equal(uri, 'ui://lot-map/panel.html', 'All installed chat servers must recognize the advertised address');
    const server = registered.name;
    const resource = await request('mcpServer/resource/read', { threadId: first.id, server, uri });
    assert.match(resource.contents[0].text, /<title>Lot Map<\/title>/);
    assert.equal(resource.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.deepEqual(resource.contents[0]._meta['openai/ui'], {
      availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen',
    });

    const tool = (threadId, name, args = {}, metadata) => request('mcpServer/tool/call', {
      threadId, server, tool: name, arguments: args, ...(metadata && { _meta: metadata }),
    });
    const firstOpen = await tool(first.id, 'open_map', {}, { threadId: second.id });
    assert.equal(firstOpen._meta?.ui?.resourceUri, uri, 'Result-only renderers need the same panel address');
    const secondOpen = await tool(second.id, 'open_map');
    const bindingA = firstOpen._meta?.binding;
    const bindingB = secondOpen._meta?.binding;
    assert.match(bindingA, /^[0-9a-f]{64}$/);
    assert.match(bindingB, /^[0-9a-f]{64}$/);
    assert.notEqual(bindingA, bindingB, 'Codex must replace caller-provided thread identity');
    const read = (id, binding, revision) => tool(id, 'read_board', { binding, ...(revision && { revision }) });
    assert.equal((await read(second.id, bindingA)).isError, true);
    assert.equal((await read(first.id, bindingB)).isError, true);

    const { turn } = await request('turn/start', {
      threadId: first.id,
      input: [{ type: 'text', text: 'Synthetic Lot Map API smoke test.', text_elements: [] }],
    });
    await waitFor(() => mockResponse, 'the held-open loopback model request');
    const turnIsComplete = () => notices.some(({ method, params }) => method === 'turn/completed' && params.turn.id === turn.id);
    assert(!turnIsComplete());
    let original;
    await waitFor(async () => {
      original = (await read(first.id, bindingA))._meta;
      const { entries, codex } = original.board;
      return Number.isSafeInteger(codex.startedAt) && codex.state === 'active' &&
        entries.some(({ label }) => label === 'Prompt submitted') &&
        entries.some(({ station, status }) => station === 'model' && status === 'run');
    }, 'runtime-dispatched session, prompt, and live model hooks');
    synthetic(pluginRoot, first.id, turn.id, 'PreToolUse', { tool_name: 'Bash', tool_use_id: 'fixture-a' });
    synthetic(pluginRoot, second.id, 'fixture-b-turn', 'PreToolUse', { tool_name: 'apply_patch', tool_use_id: 'fixture-b' });
    const [afterA, afterB] = await Promise.all([read(first.id, bindingA, original.revision), read(second.id, bindingB)]);
    assert(afterA._meta.board.entries.some(({ label }) => label === 'Shell command'));
    assert(!afterA._meta.board.entries.some(({ label }) => label === 'Apply patch'));
    assert(afterB._meta.board.entries.some(({ label }) => label === 'Apply patch'));
    assert(!afterB._meta.board.entries.some(({ label }) => label === 'Shell command'));
    const openBrowser = async (thread, otherThread) => {
      const { structuredContent } = await tool(thread, 'open_browser_map');
      const handle = structuredContent?.handle;
      assert.match(handle, /^[A-Za-z0-9_-]{43}$/);
      const wrongChat = redeemFromChat(pluginRoot, handle, otherThread);
      assert.equal(wrongChat.status, 1);
      assert.equal(wrongChat.stdout, '');
      const redeemed = redeemFromChat(pluginRoot, handle, thread);
      assert.equal(redeemed.status, 0);
      const replayed = redeemFromChat(pluginRoot, handle, thread);
      assert.equal(replayed.status, 1);
      assert.equal(replayed.stdout, '');
      return readBrowserMap(redeemed.stdout.trim());
    };
    const [browserA, browserB] = await Promise.all([
      openBrowser(first.id, second.id), openBrowser(second.id, first.id),
    ]);
    assert.deepEqual(browserA.board, afterA._meta.board);
    assert.deepEqual(browserB.board, afterB._meta.board);
    const unchanged = await read(first.id, bindingA, afterA._meta.revision);
    assert.equal(unchanged._meta.revision, afterA._meta.revision);
    assert.equal(unchanged._meta.board, undefined);
    assert(!turnIsComplete(), 'both boards must update before the mock model finishes');
    mockResponse.end('data: {"type":"response.completed","response":{"id":"fixture-response","usage":{"input_tokens":3,"output_tokens":2,"total_tokens":5}}}\n\n');
    await waitFor(turnIsComplete, 'turn completion');
    await waitFor(async () => {
      const { board } = (await read(first.id, bindingA))._meta;
      return board.codex.state === 'idle' && board.codex.tokenUsage?.totalTokens === 5 &&
        board.entries.some(({ label }) => label === 'Turn stopped') &&
        board.entries.some(({ station, status }) => station === 'model' && status === 'ok');
    }, 'runtime-dispatched completed model and stop hooks');
  });
  console.log('Trusted runtime hooks drove active and completed views in both isolated chat transports');

  const manifest = join(marketplace, 'codex', '.codex-plugin', 'plugin.json');
  const next = JSON.parse(await readFile(manifest, 'utf8'));
  next.version = next.version.replace(/\d+$/, (patch) => String(Number(patch) + 1));
  await writeFile(manifest, JSON.stringify(next));
  const installed = join(install(), '.codex-plugin', 'plugin.json');
  assert.equal(JSON.parse(await readFile(installed, 'utf8')).version, next.version);
  cli('plugin', 'remove', plugin);
  await assert.rejects(access(installed), { code: 'ENOENT' });
  cli('plugin', 'marketplace', 'remove', 'lot-map-local');
  assert(!cli('plugin', 'marketplace', 'list').includes('lot-map-local'));
  console.log('Local plugin upgrade by reinstall, removal, and marketplace removal passed');
} finally {
  mock.closeAllConnections();
  await new Promise((resolve) => mock.close(resolve));
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
