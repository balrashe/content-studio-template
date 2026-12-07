-- Indexes for the narrow post reads in lib/posts-read.ts: a post by account (by-id reads, baselines), by publish time
-- (window reads), by url (link lookup), and discovered posts by publish time (the Hot now window).
CREATE INDEX `discovered_published` ON `discovered_posts` (`published_at`);--> statement-breakpoint
CREATE INDEX `posts_account_published` ON `posts` (`account_id`,`published_at`);--> statement-breakpoint
CREATE INDEX `posts_published` ON `posts` (`published_at`);--> statement-breakpoint
CREATE INDEX `posts_url` ON `posts` (`url`);