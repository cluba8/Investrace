CREATE TABLE `corrections` (
	`id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`record_type` text NOT NULL,
	`record_id` text NOT NULL,
	`reason` text NOT NULL,
	`corrected_data_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `corrections_decision_idx` ON `corrections` (`decision_id`,`created_at`);--> statement-breakpoint
ALTER TABLE `decisions` ADD `voided_at` text;--> statement-breakpoint
ALTER TABLE `decisions` ADD `void_reason` text;--> statement-breakpoint
ALTER TABLE `reviews` ADD `judgment_score` integer;--> statement-breakpoint
ALTER TABLE `reviews` ADD `execution_score` integer;--> statement-breakpoint
ALTER TABLE `reviews` ADD `result_score` integer;--> statement-breakpoint
ALTER TABLE `reviews` ADD `luck_score` integer;