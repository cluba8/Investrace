CREATE TABLE `snapshot_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`snapshot_id` text NOT NULL,
	`account_key` text NOT NULL,
	`name` text NOT NULL,
	`cash_value` real NOT NULL,
	`cash_currency` text NOT NULL,
	FOREIGN KEY (`snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `snapshot_accounts_snapshot_idx` ON `snapshot_accounts` (`snapshot_id`,`name`);--> statement-breakpoint
ALTER TABLE `snapshot_positions` ADD `account_id` text REFERENCES snapshot_accounts(id);