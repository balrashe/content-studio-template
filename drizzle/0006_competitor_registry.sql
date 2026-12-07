CREATE TABLE `competitors` (
	`account_id` text PRIMARY KEY NOT NULL,
	`creator` text NOT NULL,
	`handle` text NOT NULL,
	`platform` text NOT NULL,
	`tier` integer DEFAULT 2 NOT NULL,
	`url` text,
	`source_type` text DEFAULT 'apify' NOT NULL,
	`shared_task_env` text,
	`require_video` integer DEFAULT 0 NOT NULL,
	`field_map` text NOT NULL,
	`inherited_from` text,
	`enabled` integer DEFAULT 1 NOT NULL,
	`in_task` integer DEFAULT 0 NOT NULL,
	`task_max_items` integer,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `competitors_platform` ON `competitors` (`platform`);
