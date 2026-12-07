CREATE TABLE `trials` (
	`id` text PRIMARY KEY NOT NULL,
	`platform` text DEFAULT 'Instagram' NOT NULL,
	`reel_ref` text,
	`reel_url` text,
	`published_at` text NOT NULL,
	`views` integer,
	`likes` integer,
	`comments` integer,
	`shares` integer,
	`saves` integer,
	`hook` text,
	`theme` text,
	`format_class` text,
	`note` text,
	`missing_reason` text,
	`linked_post_id` text,
	`linked_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `trials_views` ON `trials` (`views`);--> statement-breakpoint
CREATE INDEX `trials_published` ON `trials` (`published_at`);
