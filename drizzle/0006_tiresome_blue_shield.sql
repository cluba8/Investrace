ALTER TABLE `executions` ADD `account_key` text;--> statement-breakpoint
ALTER TABLE `executions` ADD `portfolio_before_snapshot_id` text REFERENCES portfolio_snapshots(id);--> statement-breakpoint
ALTER TABLE `executions` ADD `portfolio_snapshot_id` text REFERENCES portfolio_snapshots(id);