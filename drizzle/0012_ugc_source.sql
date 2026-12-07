-- Which collector last wrote a UGC account: 'oneup' from lib/ugc.ts, 'apify' for a one-off scrape. The page says so.
ALTER TABLE `ugc_accounts` ADD `source` text;
