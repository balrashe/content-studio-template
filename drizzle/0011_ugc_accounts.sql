CREATE TABLE `ugc_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`published_at` text NOT NULL,
	`url` text NOT NULL,
	`caption` text,
	`thumbnail` text,
	`views` integer,
	`likes` integer,
	`comments` integer,
	`shares` integer,
	`saves` integer,
	`observed_at` text NOT NULL,
	`missing_reason` text
);
--> statement-breakpoint
CREATE INDEX `ugc_posts_account_published` ON `ugc_posts` (`account_id`,`published_at`);
--> statement-breakpoint
CREATE TABLE `ugc_accounts` (
	`account_id` text PRIMARY KEY NOT NULL,
	`followers` integer,
	`followers_observed_at` text,
	`last_run_at` text,
	`last_status` text,
	`last_error` text,
	`posts_count` integer NOT NULL DEFAULT 0
);
