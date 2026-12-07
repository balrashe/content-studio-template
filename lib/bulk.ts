/** One bound JSON document keeps D1 imports below the per-invocation statement limit. */
export function bulk(db:D1Database,table:string,columns:string[],rows:unknown[][],suffix='',extra:string[]=[]){
 if(!/^[a-z_]+$/.test(table)||columns.some(c=>!/^[a-z_]+$/.test(c)))throw new Error('Invalid SQL identifier');
 return db.prepare(`INSERT INTO ${table} (${columns.join(',')}) SELECT ${columns.map((_,i)=>`json_extract(value,'$[${i}]')`).join(',')} FROM json_each(?) WHERE true ${suffix}`).bind(JSON.stringify(rows),...extra);
}
