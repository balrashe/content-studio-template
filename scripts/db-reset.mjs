// Deletes the LOCAL development database (never the deployed one) and creates an empty one.
// Stop `npm run dev` first: Windows will not delete a database that is open.
import {rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
rmSync('.wrangler/state/v3/d1', {recursive: true, force: true});
process.exit(spawnSync(process.execPath, ['scripts/db-init.mjs'], {stdio: 'inherit'}).status ?? 1);
