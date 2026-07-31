CREATE TABLE `discipline_assessments` (
	`id` text PRIMARY KEY NOT NULL,
	`discipline_id` text NOT NULL,
	`case_id` text,
	`decision_id` text,
	`review_id` text,
	`outcome` text NOT NULL,
	`assessment_source` text DEFAULT 'human_confirmed' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`assessed_at` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`discipline_id`) REFERENCES `investment_disciplines`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`case_id`) REFERENCES `investment_cases`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`review_id`) REFERENCES `case_reviews`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `discipline_assessments_discipline_idx` ON `discipline_assessments` (`discipline_id`,`assessed_at`);--> statement-breakpoint
CREATE INDEX `discipline_assessments_decision_idx` ON `discipline_assessments` (`decision_id`);--> statement-breakpoint
CREATE INDEX `discipline_assessments_review_idx` ON `discipline_assessments` (`review_id`);--> statement-breakpoint
CREATE TABLE `discipline_evidence` (
	`id` text PRIMARY KEY NOT NULL,
	`discipline_id` text NOT NULL,
	`evidence_type` text NOT NULL,
	`evidence_id` text NOT NULL,
	`relation` text DEFAULT 'source' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`discipline_id`) REFERENCES `investment_disciplines`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `discipline_evidence_unique_idx` ON `discipline_evidence` (`discipline_id`,`evidence_type`,`evidence_id`,`relation`);--> statement-breakpoint
CREATE INDEX `discipline_evidence_discipline_idx` ON `discipline_evidence` (`discipline_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `discipline_evidence_source_idx` ON `discipline_evidence` (`evidence_type`,`evidence_id`);--> statement-breakpoint
CREATE TABLE `investment_disciplines` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`lineage_root_id` text NOT NULL,
	`name` text NOT NULL,
	`category` text NOT NULL,
	`normalized_rule` text NOT NULL,
	`rationale` text NOT NULL,
	`applicability_json` text NOT NULL,
	`trigger_conditions` text NOT NULL,
	`prohibited_actions` text NOT NULL,
	`exceptions` text NOT NULL,
	`status` text DEFAULT 'draft' NOT NULL,
	`confidence` real DEFAULT 0.5 NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`supersedes_id` text,
	`validation_count` integer DEFAULT 0 NOT NULL,
	`last_validated_at` text,
	`activated_at` text,
	`deprecated_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `investment_disciplines_lineage_version_idx` ON `investment_disciplines` (`user_id`,`lineage_root_id`,`version`);--> statement-breakpoint
CREATE INDEX `investment_disciplines_user_status_idx` ON `investment_disciplines` (`user_id`,`status`,`updated_at`);--> statement-breakpoint
CREATE INDEX `investment_disciplines_supersedes_idx` ON `investment_disciplines` (`supersedes_id`);