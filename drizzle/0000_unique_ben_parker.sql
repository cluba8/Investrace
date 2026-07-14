CREATE TABLE `decisions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`snapshot_id` text,
	`status` text NOT NULL,
	`company` text NOT NULL,
	`symbol` text NOT NULL,
	`action` text NOT NULL,
	`decision_date` text NOT NULL,
	`target_weight` real,
	`questionnaire_version` integer NOT NULL,
	`answers_json` text NOT NULL,
	`content_hash` text,
	`next_review_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`finalized_at` text
);
--> statement-breakpoint
CREATE TABLE `executions` (
	`id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`side` text NOT NULL,
	`executed_at` text NOT NULL,
	`price` real NOT NULL,
	`quantity` real NOT NULL,
	`fees` real NOT NULL,
	`note` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `portfolio_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`total_value` real NOT NULL,
	`cash_value` real NOT NULL,
	`currency` text NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`review_type` text NOT NULL,
	`reviewed_at` text NOT NULL,
	`thesis_status` text NOT NULL,
	`outcome` text NOT NULL,
	`lessons` text NOT NULL,
	`next_review_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `snapshot_positions` (
	`id` text PRIMARY KEY NOT NULL,
	`snapshot_id` text NOT NULL,
	`symbol` text NOT NULL,
	`name` text NOT NULL,
	`quantity` real NOT NULL,
	`price` real NOT NULL,
	`market_value` real NOT NULL,
	`weight` real NOT NULL,
	`currency` text NOT NULL,
	`sector` text
);
