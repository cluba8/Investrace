CREATE TABLE `asset_accounts` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`account_key` text NOT NULL,
	`account_type` text NOT NULL,
	`institution` text DEFAULT '' NOT NULL,
	`name` text NOT NULL,
	`base_currency` text NOT NULL,
	`valuation_mode` text NOT NULL,
	`include_in_total_assets` integer DEFAULT true NOT NULL,
	`stale_after_days` integer,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`archived_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `asset_accounts_user_key_idx` ON `asset_accounts` (`user_id`,`account_key`);--> statement-breakpoint
CREATE INDEX `asset_accounts_user_type_idx` ON `asset_accounts` (`user_id`,`account_type`,`archived_at`);--> statement-breakpoint
CREATE TABLE `manual_asset_valuations` (
	`id` text PRIMARY KEY NOT NULL,
	`manual_asset_id` text NOT NULL,
	`value` real NOT NULL,
	`currency` text NOT NULL,
	`as_of` text NOT NULL,
	`recorded_at` text NOT NULL,
	`source` text DEFAULT 'manual' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`idempotency_key` text,
	FOREIGN KEY (`manual_asset_id`) REFERENCES `manual_assets`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `manual_asset_valuations_asset_time_idx` ON `manual_asset_valuations` (`manual_asset_id`,`as_of`,`recorded_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `manual_asset_valuations_idempotency_idx` ON `manual_asset_valuations` (`manual_asset_id`,`idempotency_key`);--> statement-breakpoint
CREATE TABLE `manual_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`account_id` text NOT NULL,
	`name` text NOT NULL,
	`asset_type` text NOT NULL,
	`currency` text NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`archived_at` text,
	FOREIGN KEY (`account_id`) REFERENCES `asset_accounts`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `manual_assets_account_idx` ON `manual_assets` (`account_id`,`archived_at`);--> statement-breakpoint
CREATE TABLE `total_asset_snapshot_items` (
	`id` text PRIMARY KEY NOT NULL,
	`snapshot_id` text NOT NULL,
	`account_id` text NOT NULL,
	`account_key` text NOT NULL,
	`account_name` text NOT NULL,
	`account_type` text NOT NULL,
	`institution` text DEFAULT '' NOT NULL,
	`asset_id` text,
	`asset_name` text NOT NULL,
	`asset_type` text NOT NULL,
	`native_value` real NOT NULL,
	`native_currency` text NOT NULL,
	`converted_value` real,
	`display_currency` text NOT NULL,
	`valuation_source` text NOT NULL,
	`as_of` text,
	`recorded_at` text,
	`freshness_status` text NOT NULL,
	FOREIGN KEY (`snapshot_id`) REFERENCES `total_asset_snapshots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `total_asset_snapshot_items_snapshot_idx` ON `total_asset_snapshot_items` (`snapshot_id`,`account_id`);--> statement-breakpoint
CREATE TABLE `total_asset_snapshots` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`display_currency` text NOT NULL,
	`status` text NOT NULL,
	`total_value` real,
	`totals_json` text NOT NULL,
	`issues_json` text NOT NULL,
	`source` text NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `total_asset_snapshots_user_created_idx` ON `total_asset_snapshots` (`user_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `snapshot_accounts` ADD `asset_account_id` text;--> statement-breakpoint
ALTER TABLE `snapshot_accounts` ADD `account_type` text DEFAULT 'brokerage' NOT NULL;--> statement-breakpoint
ALTER TABLE `snapshot_accounts` ADD `institution` text DEFAULT '' NOT NULL;--> statement-breakpoint
CREATE INDEX `snapshot_accounts_asset_account_idx` ON `snapshot_accounts` (`asset_account_id`);