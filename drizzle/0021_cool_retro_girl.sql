CREATE TABLE `case_reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`decision_id` text,
	`review_type` text NOT NULL,
	`reviewed_at` text NOT NULL,
	`thesis_status` text NOT NULL,
	`outcome` text NOT NULL,
	`lessons` text NOT NULL,
	`next_action` text DEFAULT 'observe' NOT NULL,
	`judgment_score` integer,
	`execution_score` integer,
	`result_score` integer,
	`luck_score` integer,
	`next_review_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`case_id`) REFERENCES `investment_cases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `case_reviews_case_idx` ON `case_reviews` (`case_id`,`reviewed_at`);--> statement-breakpoint
CREATE INDEX `case_reviews_decision_idx` ON `case_reviews` (`decision_id`);