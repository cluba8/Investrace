CREATE TABLE `cash_ledger_entries` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_key` text NOT NULL,
	`entry_type` text NOT NULL,
	`amount` real NOT NULL,
	`currency` text NOT NULL,
	`occurred_at` text NOT NULL,
	`note` text NOT NULL,
	`reference` text,
	`source` text NOT NULL,
	`reversal_of_id` text,
	`portfolio_before_snapshot_id` text NOT NULL,
	`portfolio_snapshot_id` text NOT NULL,
	`audit_request_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`portfolio_before_snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`portfolio_snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `cash_ledger_user_account_occurred_idx` ON `cash_ledger_entries` (`user_id`,`account_key`,`occurred_at`);