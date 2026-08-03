CREATE TABLE `execution_replay_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`corrected_execution_id` text NOT NULL,
	`base_snapshot_id` text NOT NULL,
	`expected_head_snapshot_id` text NOT NULL,
	`final_snapshot_id` text NOT NULL,
	`execution_count` integer NOT NULL,
	`state_fingerprint` text NOT NULL,
	`audit_request_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`corrected_execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`base_snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`expected_head_snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`final_snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `execution_replay_user_created_idx` ON `execution_replay_runs` (`user_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `execution_replay_execution_idx` ON `execution_replay_runs` (`corrected_execution_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `execution_replay_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`replay_run_id` text NOT NULL,
	`execution_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`portfolio_before_snapshot_id` text NOT NULL,
	`portfolio_snapshot_id` text NOT NULL,
	`effective_execution_json` text NOT NULL,
	`settlement_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`replay_run_id`) REFERENCES `execution_replay_runs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`portfolio_before_snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`portfolio_snapshot_id`) REFERENCES `portfolio_snapshots`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `execution_replay_steps_sequence_idx` ON `execution_replay_steps` (`replay_run_id`,`sequence`);--> statement-breakpoint
CREATE INDEX `execution_replay_steps_execution_idx` ON `execution_replay_steps` (`execution_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `corrections` ADD `replay_run_id` text;