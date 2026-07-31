ALTER TABLE `executions` ADD `instrument_type` text DEFAULT 'equity' NOT NULL;--> statement-breakpoint
ALTER TABLE `executions` ADD `contract_multiplier` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `snapshot_positions` ADD `instrument_type` text DEFAULT 'equity' NOT NULL;--> statement-breakpoint
ALTER TABLE `snapshot_positions` ADD `contract_multiplier` integer DEFAULT 1 NOT NULL;