CREATE TABLE `decision_amendments` (
	`id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`amendment_type` text NOT NULL,
	`version` integer NOT NULL,
	`payload_json` text NOT NULL,
	`reason` text NOT NULL,
	`audit_request_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `decision_amendments_version_idx` ON `decision_amendments` (`decision_id`,`version`);--> statement-breakpoint
CREATE TABLE `execution_attributions` (
	`id` text PRIMARY KEY NOT NULL,
	`execution_id` text NOT NULL,
	`effective_decision_id` text NOT NULL,
	`effective_decision_leg_id` text,
	`effective_case_id` text,
	`lifecycle_role` text NOT NULL,
	`position_effect` text NOT NULL,
	`plan_source_type` text,
	`plan_source_id` text,
	`plan_source_version` integer,
	`reason` text NOT NULL,
	`audit_request_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`execution_id`) REFERENCES `executions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`effective_decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`effective_decision_leg_id`) REFERENCES `decision_legs`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`effective_case_id`) REFERENCES `investment_cases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `execution_attributions_execution_idx` ON `execution_attributions` (`execution_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `execution_attributions_decision_idx` ON `execution_attributions` (`effective_decision_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `execution_attributions_case_idx` ON `execution_attributions` (`effective_case_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `investment_case_aliases` (
	`id` text PRIMARY KEY NOT NULL,
	`source_case_id` text NOT NULL,
	`target_case_id` text NOT NULL,
	`reason` text NOT NULL,
	`audit_request_id` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`source_case_id`) REFERENCES `investment_cases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`target_case_id`) REFERENCES `investment_cases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `investment_case_aliases_source_idx` ON `investment_case_aliases` (`source_case_id`);--> statement-breakpoint
CREATE INDEX `investment_case_aliases_target_idx` ON `investment_case_aliases` (`target_case_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `executions` ADD `lifecycle_role` text;--> statement-breakpoint
ALTER TABLE `executions` ADD `position_effect` text;--> statement-breakpoint
ALTER TABLE `executions` ADD `plan_source_type` text;--> statement-breakpoint
ALTER TABLE `executions` ADD `plan_source_id` text;--> statement-breakpoint
ALTER TABLE `executions` ADD `plan_source_version` integer;