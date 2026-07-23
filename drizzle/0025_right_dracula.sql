CREATE TABLE `dividend_market_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`symbol` text NOT NULL,
	`fiscal_year` integer NOT NULL,
	`status` text NOT NULL,
	`payload_json` text NOT NULL,
	`source` text NOT NULL,
	`fetched_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `dividend_market_snapshot_unique_idx` ON `dividend_market_snapshots` (`user_id`,`symbol`,`fiscal_year`);--> statement-breakpoint
CREATE INDEX `dividend_market_snapshot_fetched_idx` ON `dividend_market_snapshots` (`user_id`,`fetched_at`);