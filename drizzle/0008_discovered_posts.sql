CREATE TABLE `discovered_posts` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text NOT NULL,
	`handle` text NOT NULL,
	`author_name` text,
	`author_id` text,
	`author_followers` integer,
	`url` text NOT NULL,
	`published_at` text NOT NULL,
	`first_seen_at` text NOT NULL,
	`last_seen_at` text NOT NULL,
	`observed_at` text NOT NULL,
	`views` integer,
	`likes` integer,
	`comments` integer,
	`saves` integer,
	`shares` integer,
	`duration` real,
	`caption` text,
	`hashtags` text DEFAULT '[]' NOT NULL,
	`theme` text,
	`theme_id` text,
	`sponsored` integer DEFAULT 0 NOT NULL,
	`sponsored_reason` text,
	`search_term` text NOT NULL,
	`search_kind` text NOT NULL,
	`actor` text NOT NULL,
	`run_id` text,
	`missing_reason` text,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `discovered_views` ON `discovered_posts` (`views`);--> statement-breakpoint
CREATE INDEX `discovered_platform_handle` ON `discovered_posts` (`platform`,`handle`);
