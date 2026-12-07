// Minimal MCP server over newline-delimited JSON-RPC 2.0 (stdio). Hand rolled to keep zero dependencies.
import {createClient, AgentError} from './client.mjs';
import {TOOLS, cleanArgs} from './tools.mjs';
import {render} from './format.mjs';

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INFO = {name: 'content-studio', version: '0.1.0'};

export function listTools() {
 return TOOLS.map((t) => ({
  name: t.name,
  title: t.title,
  description: t.description,
  inputSchema: t.inputSchema,
  annotations: {title: t.title, readOnlyHint: !t.write, destructiveHint: false, idempotentHint: true, openWorldHint: false},
 }));
}

const textResult = (text, isError = false) => ({content: [{type: 'text', text}], ...(isError ? {isError: true} : {})});

export async function callTool(name, rawArgs, {env = process.env, fetchImpl, timeoutMs, clientOpts} = {}) {
 const tool = TOOLS.find((t) => t.name === name);
 if (!tool) return textResult(`Unknown tool: ${name}`, true);
 let args;
 try { args = cleanArgs(tool, rawArgs); } catch (e) { return textResult(`Invalid arguments: ${e.message}`, true); }
 try {
  const client = createClient({env, fetchImpl, timeoutMs, ...clientOpts});
  return textResult(render(name, await tool.call(client, args)));
 } catch (e) {
  if (e instanceof AgentError) return textResult(e.message, true);
  return textResult(`Unexpected error: ${e?.message || 'unknown'}`, true);
 }
}

/** Handle one JSON-RPC message. Returns a response object, or null for notifications. */
export async function handleMessage(msg, opts = {}) {
 const {id, method, params} = msg || {};
 const isRequest = id !== undefined && id !== null;
 const ok = (result) => ({jsonrpc: '2.0', id, result});
 const fail = (code, message) => ({jsonrpc: '2.0', id: isRequest ? id : null, error: {code, message}});
 if (!method) return isRequest ? fail(-32600, 'Invalid request') : null;
 if (!isRequest) return null; // notifications/initialized, notifications/cancelled, etc.
 switch (method) {
  case 'initialize': {
   const asked = params?.protocolVersion;
   return ok({protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0], capabilities: {tools: {listChanged: false}}, serverInfo: INFO,
    instructions: 'Content Studio content intelligence. Start with what_should_i_record_today. Read-only except add_to_film_list.'});
  }
  case 'ping': return ok({});
  case 'tools/list': return ok({tools: listTools()});
  case 'tools/call': {
   if (!params || typeof params.name !== 'string') return fail(-32602, 'tools/call needs a tool name');
   return ok(await callTool(params.name, params.arguments, opts));
  }
  default: return fail(-32601, `Method not found: ${method}`);
 }
}

export async function serveStdio({input = process.stdin, output = process.stdout, ...opts} = {}) {
 let buf = '';
 const pending = new Set();
 const send = (obj) => output.write(`${JSON.stringify(obj)}\n`);
 const onLine = (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return send({jsonrpc: '2.0', id: null, error: {code: -32700, message: 'Parse error'}}); }
  const p = handleMessage(msg, opts).then((r) => { if (r) send(r); }).catch(() => send({jsonrpc: '2.0', id: msg?.id ?? null, error: {code: -32603, message: 'Internal error'}})).finally(() => pending.delete(p));
  pending.add(p);
 };
 input.setEncoding('utf8');
 input.on('data', (chunk) => {
  buf += chunk;
  let i;
  while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
 });
 await new Promise((resolve) => input.on('end', resolve));
 if (buf.trim()) onLine(buf);
 await Promise.all(pending);
}
