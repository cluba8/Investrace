PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_notification_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`decision_id` text,
	`company` text,
	`symbol` text,
	`rule_type` text NOT NULL,
	`threshold` real,
	`action_text` text NOT NULL,
	`schedule` text,
	`starts_on` text,
	`expires_on` text,
	`scheduled_at` text,
	`time_zone` text,
	`title` text,
	`email_enabled` integer DEFAULT true NOT NULL,
	`status` text NOT NULL,
	`last_checked_session` text,
	`triggered_at` text,
	`triggered_price` real,
	`cancelled_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
INSERT INTO `__new_notification_rules`("id", "user_id", "decision_id", "company", "symbol", "rule_type", "threshold", "action_text", "schedule", "starts_on", "expires_on", "scheduled_at", "time_zone", "title", "email_enabled", "status", "last_checked_session", "triggered_at", "triggered_price", "cancelled_at", "created_at", "updated_at") SELECT "id", "user_id", "decision_id", "company", "symbol", "rule_type", "threshold", "action_text", "schedule", "starts_on", "expires_on", NULL, NULL, NULL, "email_enabled", "status", "last_checked_session", "triggered_at", "triggered_price", "cancelled_at", "created_at", "updated_at" FROM `notification_rules`;--> statement-breakpoint
DROP TABLE `notification_rules`;--> statement-breakpoint
ALTER TABLE `__new_notification_rules` RENAME TO `notification_rules`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `notification_rules_user_status_idx` ON `notification_rules` (`user_id`,`status`);--> statement-breakpoint
CREATE INDEX `notification_rules_decision_idx` ON `notification_rules` (`decision_id`);
