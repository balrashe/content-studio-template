// The scrape dialog once said the automatic scrape "covers the last 7 days" after the windows were
// cut to 1 day for competitors and 3 for own accounts. The owner reads that sentence to decide
// whether to pay for a manual run, so it is held to the windows wrangler.jsonc actually sets.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const vars = JSON.parse(read('wrangler.jsonc').replace(/^\s*\/\/.*$/gm, '')).vars;
const dialog = read('components/content-workspace/scrape-dialog.tsx');
const overview = read('components/content-workspace/panels.tsx');

test('The scrape dialog states the configured daily and weekly windows, not a blanket 7 days', () => {
 assert.equal(vars.APIFY_WINDOW_OWN_DAYS, '3');
 assert.equal(vars.APIFY_WINDOW_COMPETITOR_DAYS, '1');
 assert.equal(vars.APIFY_WINDOW_WEEKLY_DAYS, '7');
 assert.equal(vars.APIFY_WINDOW_WEEKLY_DAY, 'sun');
 assert.equal(vars.APIFY_CAP_DAILY_PER_PROFILE, '10');
 assert.match(dialog, /your accounts’ last 3 days, competitors’ last day \(up to 10 posts each\), and every account’s last 7 days on Sundays/);
 assert.doesNotMatch(dialog, /already covers the last 7 days/);
 assert.match(overview, /Competitors are re-read 1 day back daily and 7 days back on Sundays/);
});

test('The app budget and the account-wide Apify usage are named as different scopes', () => {
 assert.match(dialog, /This app’s budget for runs it starts/);
 assert.match(dialog, /account-wide usage on Overview counts every run on the account/);
});

test('Overview names measured and averaged gains apart', () => {
 assert.match(overview, /measured \+ \$\{number\(averaged\)\} estimated: views gained across days a post was not read/);
 assert.doesNotMatch(overview, /days no scrape ran/);
 assert.match(overview, /The total is real; which day it arrived on is not measured/);
});
