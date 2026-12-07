CREATE TABLE `brain_documents` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`content` text NOT NULL,
	`origin` text NOT NULL,
	`reference_at` text NOT NULL,
	`imported_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `daily_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`started_at` text NOT NULL,
	`finished_at` text,
	`detail` text
);
--> statement-breakpoint
CREATE INDEX `snapshots_observed` ON `metric_snapshots` (`observed_at`);--> statement-breakpoint
CREATE INDEX `snapshots_post_observed` ON `metric_snapshots` (`post_id`,`observed_at`);