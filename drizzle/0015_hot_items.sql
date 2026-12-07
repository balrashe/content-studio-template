CREATE TABLE `hot_items` (
	`id` text PRIMARY KEY NOT NULL,
	`source` text NOT NULL,
	`published_at` text NOT NULL,
	`first_seen_at` text NOT NULL,
	`fetched_at` text NOT NULL,
	`velocity` real,
	`payload` text NOT NULL,
	`jev` text
);
--> statement-breakpoint
CREATE INDEX `hot_items_published` ON `hot_items` (`published_at`);--> statement-breakpoint
CREATE INDEX `hot_items_fetched` ON `hot_items` (`fetched_at`);
