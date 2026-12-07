CREATE TABLE `link_lookups` (
	`id` text PRIMARY KEY NOT NULL,
	`url` text NOT NULL,
	`platform` text NOT NULL,
	`status` text NOT NULL,
	`post_id` text,
	`payload` text,
	`detail` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `link_lookups_post` ON `link_lookups` (`post_id`);
