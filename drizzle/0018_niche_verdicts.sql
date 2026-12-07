CREATE TABLE `niche_verdicts` (
	`id` text PRIMARY KEY NOT NULL,
	`scope` text NOT NULL,
	`platform` text,
	`handle` text,
	`video_id` text,
	`verdict` text NOT NULL,
	`jev_prob` real,
	`caption` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `niche_verdicts_updated` ON `niche_verdicts` (`updated_at`);