CREATE TABLE `investment_cases` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`symbol` text NOT NULL,
	`company` text NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`opened_at` text NOT NULL,
	`closed_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `investment_cases_user_status_idx` ON `investment_cases` (`user_id`,`status`);--> statement-breakpoint
CREATE INDEX `investment_cases_user_symbol_idx` ON `investment_cases` (`user_id`,`symbol`);--> statement-breakpoint
ALTER TABLE `decisions` ADD `case_id` text REFERENCES investment_cases(id);--> statement-breakpoint
ALTER TABLE `decisions` ADD `prior_decision_id` text;--> statement-breakpoint
ALTER TABLE `decisions` ADD `relation_type` text DEFAULT 'initial' NOT NULL;--> statement-breakpoint
CREATE INDEX `decisions_case_created_idx` ON `decisions` (`case_id`,`created_at`);