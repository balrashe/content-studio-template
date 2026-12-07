ALTER TABLE `sources` ADD `source_type` text DEFAULT 'apify' NOT NULL;--> statement-breakpoint
ALTER TABLE `sources` ADD `config_enabled` integer DEFAULT 0 NOT NULL;