CREATE TABLE `cover_labels` (
	`post_id` text NOT NULL,
	`label_version` integer NOT NULL,
	`src` text,
	`format` text,
	`format_probs` text,
	`has_face` real,
	`has_hook_text` real,
	`clarity` real,
	`clarity_probs` text,
	`face_box` text,
	`face_box_confidence` real,
	`missing_reason` text,
	`model` text,
	`input_tokens` integer,
	`cost_usd` real,
	`labeled_at` text NOT NULL,
	PRIMARY KEY(`label_version`, `post_id`)
);
