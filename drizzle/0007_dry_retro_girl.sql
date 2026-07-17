CREATE TABLE `notification_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`rule_id` text NOT NULL,
	`channel` text NOT NULL,
	`recipient` text NOT NULL,
	`subject` text NOT NULL,
	`status` text NOT NULL,
	`error` text,
	`attempted_at` text NOT NULL,
	`sent_at` text,
	FOREIGN KEY (`rule_id`) REFERENCES `notification_rules`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `notification_deliveries_rule_idx` ON `notification_deliveries` (`rule_id`,`attempted_at`);--> statement-breakpoint
CREATE TABLE `notification_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`decision_id` text,
	`company` text NOT NULL,
	`symbol` text NOT NULL,
	`rule_type` text NOT NULL,
	`threshold` real NOT NULL,
	`action_text` text NOT NULL,
	`schedule` text NOT NULL,
	`starts_on` text NOT NULL,
	`expires_on` text,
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
CREATE INDEX `notification_rules_user_status_idx` ON `notification_rules` (`user_id`,`status`);--> statement-breakpoint
CREATE INDEX `notification_rules_decision_idx` ON `notification_rules` (`decision_id`);--> statement-breakpoint
CREATE TABLE `notification_settings` (
	`user_id` text PRIMARY KEY NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`email_enabled` integer DEFAULT false NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
ALTER TABLE `decisions` ADD `stop_loss_plan_json` text;