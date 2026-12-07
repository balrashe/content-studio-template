CREATE TABLE `ugc_payments` (
	`id` text PRIMARY KEY NOT NULL,
	`client` text NOT NULL,
	`paid_on` text NOT NULL,
	`amount_usd` real NOT NULL,
	`amount_cad` real,
	`note` text,
	`post_ids` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ugc_payments_client_paid` ON `ugc_payments` (`client`,`paid_on`);
