CREATE TABLE `unrecognised_handles` (
	`id` text PRIMARY KEY NOT NULL,
	`handle` text NOT NULL,
	`platform` text NOT NULL,
	`task_env` text,
	`posts_count` integer DEFAULT 0 NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL
);
