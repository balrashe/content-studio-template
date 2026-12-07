import table from './agent-tools.json' with {type: 'json'};

export const QUEUE_STATUSES = table.tools.find((t) => t.name === 'add_to_film_list').params.status.enum;
const MAX_CHARS = 12000;

/** One line that says what came back, without assuming the exact response shape. */
export function summarize(name, data) {
 if (Array.isArray(data)) return `${name}: ${data.length} items.`;
 if (!data || typeof data !== 'object') return `${name}: ${String(data)}`;
 const parts = [];
 for (const [k, v] of Object.entries(data)) {
  if (Array.isArray(v)) parts.push(`${v.length} ${k}`);
 }
 if (!parts.length) parts.push(`${Object.keys(data).length} fields`);
 return `${name}: ${parts.slice(0, 6).join(', ')}.`;
}

/** Summary line, then compact JSON, capped so one answer cannot flood a context window. */
export function render(name, data, max = MAX_CHARS) {
 const json = JSON.stringify(data);
 const body = json.length > max ? `${json.slice(0, max)}\n[truncated ${json.length - max} chars; narrow days or limit]` : json;
 return `${summarize(name, data)}\n${body}`;
}
