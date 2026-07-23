CREATE TABLE `dividend_forecast_inputs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`symbol` text NOT NULL,
	`company` text NOT NULL,
	`year` integer NOT NULL,
	`input_type` text NOT NULL,
	`amount_per_share` real NOT NULL,
	`currency` text NOT NULL,
	`expected_pay_date` text,
	`source_note` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `dividend_forecast_user_year_idx` ON `dividend_forecast_inputs` (`user_id`,`year`);--> statement-breakpoint
CREATE INDEX `dividend_forecast_symbol_idx` ON `dividend_forecast_inputs` (`user_id`,`symbol`);--> statement-breakpoint
CREATE TABLE `dividend_records` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_key` text NOT NULL,
	`symbol` text NOT NULL,
	`company` text NOT NULL,
	`shares` real NOT NULL,
	`gross_amount` real NOT NULL,
	`tax_amount` real DEFAULT 0 NOT NULL,
	`net_amount` real NOT NULL,
	`currency` text NOT NULL,
	`paid_at` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `dividend_records_user_paid_idx` ON `dividend_records` (`user_id`,`paid_at`);--> statement-breakpoint
CREATE INDEX `dividend_records_symbol_idx` ON `dividend_records` (`user_id`,`symbol`);