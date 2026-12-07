CREATE TABLE `sources` (
	`id` text PRIMARY KEY NOT NULL,
	`handle` text NOT NULL,
	`platform` text NOT NULL,
	`url` text,
	`enabled` integer DEFAULT 0 NOT NULL,
	`source_role` text DEFAULT 'competitor' NOT NULL,
	`last_tested_at` text,
	`last_error` text,
	`last_run_at` text,
	`last_run_status` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `posts` ADD `hook_source` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `human_reviewed` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `posts` ADD `cta_type` text;--> statement-breakpoint
ALTER TABLE `posts` ADD `cta_keyword` text;