// The stdio MCP server and the CLI both build their tools from agent-tools.json, the same table the Worker's remote MCP
// (lib/agent-mcp.ts) and the Python SDK use. Parameters, allowed values and defaults live there and nowhere else.
import table from './agent-tools.json' with {type: 'json'};

const stripSend = ({send, fallback, ...spec}) => spec;
const schemaOf = (t) => ({
 type: 'object',
 properties: Object.fromEntries(Object.entries(t.params).map(([k, s]) => [k, stripSend(s)])),
 ...(t.required?.length ? {required: t.required} : {}),
 additionalProperties: false,
});

/** Apply a tool's `shape` ops to a read. They trim what the server returns the way the remote MCP does, so a long list never floods a model. */
export function shape(tool, data, a) {
 if (!data || typeof data !== 'object' || Array.isArray(data)) return data;
 const out = {...data};
 for (const op of tool.shape || []) {
  const rows = out[op.key];
  if (op.op === 'slice' && Array.isArray(rows)) { out[op.key] = rows.slice(0, a[op.by]); if (op.total) out[op.total] = rows.length; }
  else if (op.op === 'omitKey' && !a[op.unless]) delete out[op.key];
  else if (op.op === 'omitRowKey' && !a[op.unless] && Array.isArray(rows)) out[op.key] = rows.map((r) => { if (!r || typeof r !== 'object') return r; const {[op.rowKey]: _drop, ...rest} = r; return rest; });
  else if (op.op === 'filterRows' && a[op.by] && Array.isArray(rows)) out[op.key] = rows.filter((r) => r?.[op.rowKey] === a[op.by]);
 }
 return out;
}

export const TOOLS = table.tools.map((t) => ({
 ...t,
 write: !t.readOnly,
 inputSchema: schemaOf(t),
 async call(c, a) {
  const pick = (via) => Object.fromEntries(Object.entries(t.params).filter(([, s]) => s.send === via).map(([k]) => [k, a[k]]));
  if (t.rest.method === 'POST') return c.post(t.rest.path, pick('body'));
  return shape(t, await c.get(t.rest.path, pick('query')), a);
 },
}));

const isInt = (v) => (typeof v === 'number' ? Number.isInteger(v) : typeof v === 'string' && /^-?\d+$/.test(v.trim()));

/**
 * Check args against the table and fill defaults. A value the server would quietly replace (days 21 becomes 14) is an error
 * here, naming the allowed values, instead of being sent. Numeric strings and "true"/"false" are accepted, as in the remote MCP.
 */
export function cleanArgs(tool, raw) {
 if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) throw new Error('arguments must be an object.');
 const input = raw ?? {};
 const args = {};
 for (const k of Object.keys(input)) if (!(k in tool.params)) throw new Error(`Unknown argument "${k}". Allowed: ${Object.keys(tool.params).join(', ') || 'none'}.`);
 for (const [k, spec] of Object.entries(tool.params)) {
  let v = input[k];
  if (v === undefined || v === null) {
   if (tool.required?.includes(k)) throw new Error(`${k} is required.`);
   if (spec.default !== undefined) args[k] = spec.default;
   continue;
  }
  if (spec.type === 'integer') {
   if (!isInt(v)) throw new Error(`${k} must be an integer${spec.enum ? ` and one of: ${spec.enum.join(', ')}` : spec.minimum !== undefined ? ` from ${spec.minimum} to ${spec.maximum}` : ''}.`);
   v = Number(v);
   if (spec.enum && !spec.enum.includes(v)) throw new Error(`${k} must be one of: ${spec.enum.join(', ')}.`);
   if (spec.minimum !== undefined && (v < spec.minimum || v > spec.maximum)) throw new Error(`${k} must be an integer from ${spec.minimum} to ${spec.maximum}.`);
  } else if (spec.type === 'boolean') {
   if (v === 'true' || v === 'false') v = v === 'true';
   if (typeof v !== 'boolean') throw new Error(`${k} must be true or false.`);
  } else {
   if (typeof v !== 'string' || !v.trim()) throw new Error(`${k} must be a non-empty string.`);
   v = v.trim();
   if (spec.maxLength && v.length > spec.maxLength) throw new Error(`${k} is too long (max ${spec.maxLength}).`);
   if (spec.enum && !spec.enum.includes(v)) throw new Error(`${k} must be one of: ${spec.enum.join(', ')}.`);
  }
  args[k] = v;
 }
 return args;
}

/** One CLI usage fragment per parameter, from the table: `--days 7|14|30|90`, `--limit 1-4`, `--include-transcripts`. */
export const flagName = (k) => k.replace(/_/g, '-');
export const flagHint = (k, s) => (s.type === 'boolean' ? `--${flagName(k)}` : `--${flagName(k)} ${s.enum ? s.enum.join('|') : `${s.minimum}-${s.maximum}`}`);
