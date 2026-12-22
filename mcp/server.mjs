#!/usr/bin/env node
/* An MCP server for the notebook: the tools in docs/app/lib/tools.js over stdio.
   No dependencies; Node 18 or later.

     node mcp/server.mjs                      serve the folder this repository is in
     node mcp/server.mjs --root /path/to/notebook --initials JSR --researcher "Jacob Roth"
     node mcp/server.mjs --read-only          only the tools that change nothing

   The client (Codex, Claude Code, Claude Desktop, Cowork, or anything else that speaks MCP) starts this
   process and talks JSON-RPC 2.0 on stdin and stdout, one message per line. Nothing listens on a network
   port and nothing leaves the computer. See mcp/README.md for the lines to add to each client. */

import readline from 'node:readline';
import { NodeStore } from '../docs/app/store/node.js';
import fs from 'node:fs';
import { callTool, getTool, isReadOnlyCall, mcpTools, mcpResult, FIGURE_VIEW } from '../docs/app/lib/tools.js';
import { CONVENTIONS_SUMMARY } from '../docs/app/lib/conventions.js';
import { parseFlags, resolveConfig } from './config.mjs';

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const { opt } = parseFlags(process.argv.slice(2), ['--root', '--initials', '--researcher', '--today'], ['--read-only']);
let config;
try {
  config = resolveConfig(opt);
} catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
}
const ctx = { store: new NodeStore(config.root), person: config.person, explicit: config.explicit, today: opt.today || undefined, labText: config.labText };
/* read-only: the tools that change nothing, plus the brief and the export, which then refuse to save */
const listTools = (ui) => mcpTools({ ui }).filter((t) => !opt.read_only || t.canBeReadOnly).map(({ canBeReadOnly, ...t }) => t);
let tools = listTools(false);
const allowed = new Set(tools.map((t) => t.name));
/* A client that can show pages in the chat (MCP Apps) says so; the figure tools then name the page that shows
   their pictures. Every other client gets the same pictures as image content, and the numbers as text. */
const UI_EXTENSION = 'io.modelcontextprotocol/ui';
const UI_TYPE = 'text/html;profile=mcp-app';
const view = { uri: FIGURE_VIEW, name: 'Figure', description: 'Shows the pictures of plot_data and view_figure in the chat', mimeType: UI_TYPE };
let version = VERSIONS[0];

/** A file-system error in words, without the computer's full paths. */
function plainSystemError(e) {
  const known = { ENAMETOOLONG: 'a name is too long for a file', EACCES: 'the folder or file is read-only', EPERM: 'the folder or file is read-only',
    ENOSPC: 'the disk is full', ENOENT: 'a file or folder is missing', EROFS: 'the folder is read-only' };
  return known[e.code] ? `not done: ${known[e.code]}` : `internal error: ${e.message}`;
}

const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const reply = (id, result) => send({ jsonrpc: '2.0', id, result });
const fail = (id, code, message) => send({ jsonrpc: '2.0', id, error: { code, message } });

async function handle(msg) {
  if (msg === null || typeof msg !== 'object' || Array.isArray(msg)) return fail(null, -32600, 'Invalid Request: one JSON object per line (batches are not supported)');
  const { id, method } = msg;
  const params = msg.params !== null && typeof msg.params === 'object' ? msg.params : {};
  const wantsReply = (typeof id === 'string' || typeof id === 'number');
  if (typeof method !== 'string') {
    if ('result' in msg || 'error' in msg) return undefined; // a response to something we never asked
    return fail(wantsReply ? id : null, -32600, 'Invalid Request: "method" is missing');
  }
  if (method === 'initialize') {
    version = VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0];
    const offered = ((params.capabilities || {}).extensions || {})[UI_EXTENSION];
    tools = listTools(!!offered && (!Array.isArray(offered.mimeTypes) || offered.mimeTypes.includes(UI_TYPE)));
    return reply(id, {
      protocolVersion: version,
      capabilities: { tools: { listChanged: false }, resources: {}, extensions: { [UI_EXTENSION]: { mimeTypes: [UI_TYPE] } } },
      serverInfo: { name: 'ai-eln', title: 'Plain-text lab notebook', version: '1.0.0' },
      instructions: CONVENTIONS_SUMMARY,
    });
  }
  if (!wantsReply) return; // notifications (notifications/initialized, cancelled, ...) need no answer
  if (method === 'ping') return reply(id, {});
  if (method === 'tools/list') return reply(id, { tools });
  if (method === 'resources/list') return reply(id, { resources: [view] });
  if (method === 'resources/templates/list') return reply(id, { resourceTemplates: [] });
  if (method === 'resources/read') {
    if (params.uri !== FIGURE_VIEW) return fail(id, -32002, `Resource not found: ${params.uri}`);
    const html = fs.readFileSync(new URL('./figure_view.html', import.meta.url), 'utf8');
    return reply(id, { contents: [{ uri: FIGURE_VIEW, mimeType: UI_TYPE, text: html, _meta: { ui: { prefersBorder: true } } }] });
  }
  if (method === 'tools/call') {
    if (typeof params.name !== 'string' || !getTool(params.name) || !allowed.has(params.name)) return fail(id, -32602, `Unknown tool: ${params.name}`);
    if (params.arguments !== undefined && (params.arguments === null || typeof params.arguments !== 'object' || Array.isArray(params.arguments))) {
      return fail(id, -32602, '"arguments" must be an object');
    }
    try {
      if (opt.read_only && !isReadOnlyCall(params.name, params.arguments || {})) {
        const tool = getTool(params.name);
        const how = params.name === 'export_notes' ? ' Call export_notes with format "md" and without "save" (for an .eln archive, with "return_bytes"); a folder export writes files and is not available.'
          : params.name === 'adopt_folder' ? ' Call adopt_folder without "folder" to list the folders that could be adopted; adopting one moves files and is not available.'
            : params.name === 'plot_data' ? ' Call plot_data without save_as and figure_id to look at the chart.'
              : tool.readOnlyWhen ? ' Call it without "save".' : ` ${params.name} changes the notebook and is not available.`;
        return reply(id, { content: [{ type: 'text', text: `This server is read-only.${how}` }], isError: true });
      }
      const result = await callTool(ctx, params.name, params.arguments || {});
      return reply(id, mcpResult(params.name, result, version >= '2025-06-18'));
    } catch (e) {
      const text = e.name === 'ElnError' ? e.message : plainSystemError(e);
      if (e.name !== 'ElnError' && !e.code) process.stderr.write(`${e.stack}\n`);
      return reply(id, { content: [{ type: 'text', text }], isError: true });
    }
  }
  return fail(id, -32601, `Method not found: ${method}`);
}

process.stderr.write(`ai-eln MCP server: ${config.root}${opt.read_only ? ' (read-only)' : ''}, ${tools.length} tools\n`);
let queue = Promise.resolve();
readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (e) {
    return fail(null, -32700, 'Parse error');
  }
  /* one message at a time, so two calls never write the same file at once */
  queue = queue.then(() => handle(msg)).catch((e) => process.stderr.write(`${e.stack}\n`));
});
