/* A stand-in for a chat program that supports MCP Apps, used by tests/test_figures.py:
     node tests/mcp_app_host.mjs ROOT TOOL ARGS_JSON [screenshot.png]
   It starts the MCP server, says it can show pages, calls the tool, reads the page the tool names, and shows it in a
   sandboxed frame with the content policy the specification gives as the default. Prints what the page showed. */
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import readline from 'node:readline';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const [root, tool, args, picture] = process.argv.slice(2);
const server = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'mcp', 'server.mjs'), '--root', root, '--read-only'], { stdio: ['pipe', 'pipe', 'inherit'] });
const waiting = new Map();
let next = 1;
readline.createInterface({ input: server.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)(m); });
const ask = (method, params) => new Promise((resolve) => { const id = next++; waiting.set(id, (m) => resolve(m.result)); server.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });

await ask('initialize', { protocolVersion: '2025-06-18', clientInfo: { name: 'stand-in', version: '1' }, capabilities: { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } } });
const { tools } = await ask('tools/list', {});
const uri = tools.find((t) => t.name === tool)._meta.ui.resourceUri;
const { contents: [page] } = await ask('resources/read', { uri });
const result = await ask('tools/call', { name: tool, arguments: JSON.parse(args) });

const CSP = "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'";
const web = http.createServer((req, res) => {
  if (req.url === '/view') return res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Security-Policy': CSP }).end(page.text);
  return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<!doctype html><body style="margin:0"><iframe id="f" sandbox="allow-scripts" style="border:0;width:700px;height:100px"></iframe>');
});
await new Promise((r) => web.listen(0, '127.0.0.1', r));
const browser = await chromium.launch();
const tab = await browser.newPage({ viewport: { width: 720, height: 800 } });
const errors = [];
tab.on('pageerror', (e) => errors.push(String(e)));
tab.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(m.text()); });
await tab.goto(`http://127.0.0.1:${web.address().port}/`);
const log = await tab.evaluate(({ result: r, args: a }) => new Promise((done) => {
  const frame = document.getElementById('f');
  const seen = [];
  const send = (m) => frame.contentWindow.postMessage({ jsonrpc: '2.0', ...m }, '*');
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow) return;
    seen.push(e.data.method);
    if (e.data.method === 'ui/initialize') send({ id: e.data.id, result: { protocolVersion: '2026-01-26', hostInfo: { name: 'stand-in', version: '1' }, hostCapabilities: {}, hostContext: { theme: 'light' } } });
    if (e.data.method === 'ui/notifications/initialized') { send({ method: 'ui/notifications/tool-input', params: { arguments: a } }); send({ method: 'ui/notifications/tool-result', params: r }); }
    if (e.data.method === 'ui/notifications/size-changed') { frame.style.height = `${e.data.params.height}px`; if (e.data.params.height > 150) setTimeout(() => done({ seen, height: e.data.params.height, init: seen[0] }), 200); }
  });
  setTimeout(() => done({ seen, timeout: true }), 6000);
  frame.src = '/view';
}), { result, args: JSON.parse(args) });
const frame = tab.frames()[1];
const shown = await frame.evaluate(() => ({ title: document.getElementById('title').textContent, text: document.body.innerText, pictures: [...document.images].map((i) => ({ alt: i.alt, width: i.naturalWidth })) }));
if (picture) await tab.screenshot({ path: picture, fullPage: true });
await browser.close();
web.close();
server.stdin.end();
console.log(JSON.stringify({ ...log, ...shown, errors }));
