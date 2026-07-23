CREATE TABLE `exposure_profiles` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`symbol` text NOT NULL,
	`status` text NOT NULL,
	`facts_status` text NOT NULL,
	`facts_json` text NOT NULL,
	`assignments_json` text NOT NULL,
	`source_summary` text NOT NULL,
	`model` text,
	`prompt_version` text,
	`as_of` text NOT NULL,
	`superseded_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `exposure_profiles_user_symbol_idx` ON `exposure_profiles` (`user_id`,`symbol`,`created_at`);--> statement-breakpoint
CREATE INDEX `exposure_profiles_current_idx` ON `exposure_profiles` (`user_id`,`superseded_at`);