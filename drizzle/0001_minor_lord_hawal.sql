PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_decisions` (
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
	`finalized_at` text,
	FOREIGN KEY (`snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_decisions`("id", "user_id", "snapshot_id", "status", "company", "symbol", "action", "decision_date", "target_weight", "questionnaire_version", "answers_json", "content_hash", "next_review_at", "created_at", "updated_at", "finalized_at") SELECT "id", "user_id", "snapshot_id", "status", "company", "symbol", "action", "decision_date", "target_weight", "questionnaire_version", "answers_json", "content_hash", "next_review_at", "created_at", "updated_at", "finalized_at" FROM `decisions`;--> statement-breakpoint
DROP TABLE `decisions`;--> statement-breakpoint
ALTER TABLE `__new_decisions` RENAME TO `decisions`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `decisions_user_updated_idx` ON `decisions` (`user_id`,`updated_at`);--> statement-breakpoint
CREATE TABLE `__new_executions` (
	`id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`side` text NOT NULL,
	`executed_at` text NOT NULL,
	`price` real NOT NULL,
	`quantity` real NOT NULL,
	`fees` real NOT NULL,
	`note` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_executions`("id", "decision_id", "side", "executed_at", "price", "quantity", "fees", "note", "created_at") SELECT "id", "decision_id", "side", "executed_at", "price", "quantity", "fees", "note", "created_at" FROM `executions`;--> statement-breakpoint
DROP TABLE `executions`;--> statement-breakpoint
ALTER TABLE `__new_executions` RENAME TO `executions`;--> statement-breakpoint
CREATE INDEX `executions_decision_idx` ON `executions` (`decision_id`,`executed_at`);--> statement-breakpoint
CREATE INDEX `snapshots_user_created_idx` ON `portfolio_snapshots` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `__new_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`review_type` text NOT NULL,
	`reviewed_at` text NOT NULL,
	`thesis_status` text NOT NULL,
	`outcome` text NOT NULL,
	`lessons` text NOT NULL,
	`next_review_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_reviews`("id", "decision_id", "review_type", "reviewed_at", "thesis_status", "outcome", "lessons", "next_review_at", "created_at") SELECT "id", "decision_id", "review_type", "reviewed_at", "thesis_status", "outcome", "lessons", "next_review_at", "created_at" FROM `reviews`;--> statement-breakpoint
DROP TABLE `reviews`;--> statement-breakpoint
ALTER TABLE `__new_reviews` RENAME TO `reviews`;--> statement-breakpoint
CREATE INDEX `reviews_decision_idx` ON `reviews` (`decision_id`,`reviewed_at`);--> statement-breakpoint
CREATE TABLE `__new_snapshot_positions` (
	`id` text PRIMARY KEY NOT NULL,
	`snapshot_id` text NOT NULL,
	`symbol` text NOT NULL,
	`name` text NOT NULL,
	`quantity` real NOT NULL,
	`price` real NOT NULL,
	`market_value` real NOT NULL,
	`weight` real NOT NULL,
	`currency` text NOT NULL,
	`sector` text,
	FOREIGN KEY (`snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_snapshot_positions`("id", "snapshot_id", "symbol", "name", "quantity", "price", "market_value", "weight", "currency", "sector") SELECT "id", "snapshot_id", "symbol", "name", "quantity", "price", "market_value", "weight", "currency", "sector" FROM `snapshot_positions`;--> statement-breakpoint
DROP TABLE `snapshot_positions`;--> statement-breakpoint
ALTER TABLE `__new_snapshot_positions` RENAME TO `snapshot_positions`;--> statement-breakpoint
CREATE INDEX `positions_snapshot_idx` ON `snapshot_positions` (`snapshot_id`,`weight`);