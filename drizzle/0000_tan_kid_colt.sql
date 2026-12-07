CREATE TABLE `creators` (
	`id` text PRIMARY KEY NOT NULL,
	`idea_only` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`creator` text NOT NULL,
	`handle` text NOT NULL,
	`platform` text NOT NULL,
	`tier` integer NOT NULL,
	`own` integer DEFAULT 0 NOT NULL,
	`url` text
);
--> statement-breakpoint
CREATE TABLE `posts` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`published_at` text NOT NULL,
	`url` text NOT NULL,
	`format_class` text NOT NULL,
	`hook` text,
	`theme` text,
	`views_vs_floor` real,
	`is_outlier` integer,
	`payload` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `remake_queue` (
	`post_id` text PRIMARY KEY NOT NULL,
	`status` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `scrape_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`started_at` text NOT NULL,
	`posts_count` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE `metric_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`post_id` text NOT NULL,
	`observed_at` text NOT NULL,
	`views` integer,
	`likes` integer,
	`comments` integer,
	`saves` integer,
	`raw` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `themes` (
	`id` text PRIMARY KEY NOT NULL,
	`label` text NOT NULL
);
