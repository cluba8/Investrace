CREATE TABLE `portfolio_value_closes` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`close_date` text NOT NULL,
	`totals_json` text NOT NULL,
	`recorded_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `portfolio_value_closes_user_date_idx` ON `portfolio_value_closes` (`user_id`,`close_date`);--> statement-breakpoint
CREATE INDEX `portfolio_value_closes_recorded_idx` ON `portfolio_value_closes` (`user_id`,`recorded_at`);