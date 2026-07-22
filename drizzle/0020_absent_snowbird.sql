CREATE TABLE `case_instruments` (
	`id` text PRIMARY KEY NOT NULL,
	`case_id` text NOT NULL,
	`symbol` text NOT NULL,
	`name` text NOT NULL,
	`role` text DEFAULT 'primary' NOT NULL,
	`added_at` text NOT NULL,
	`removed_at` text,
	FOREIGN KEY (`case_id`) REFERENCES `investment_cases`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `case_instruments_case_idx` ON `case_instruments` (`case_id`,`added_at`);--> statement-breakpoint
CREATE INDEX `case_instruments_symbol_idx` ON `case_instruments` (`symbol`);--> statement-breakpoint
CREATE TABLE `decision_legs` (
	`id` text PRIMARY KEY NOT NULL,
	`decision_id` text NOT NULL,
	`symbol` text NOT NULL,
	`company` text NOT NULL,
	`action` text NOT NULL,
	`sequence` integer DEFAULT 0 NOT NULL,
	`target_weight` real,
	`plan_price_min` real,
	`plan_price_max` real,
	`plan_quantity` real,
	`execution_deadline` text,
	`cancel_conditions` text DEFAULT '' NOT NULL,
	`funding_leg_id` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `decision_legs_decision_idx` ON `decision_legs` (`decision_id`,`sequence`);--> statement-breakpoint
CREATE INDEX `decision_legs_symbol_idx` ON `decision_legs` (`symbol`);--> statement-breakpoint
ALTER TABLE `executions` ADD `decision_leg_id` text REFERENCES decision_legs(id);--> statement-breakpoint
ALTER TABLE `investment_cases` ADD `title` text;--> statement-breakpoint
ALTER TABLE `investment_cases` ADD `thesis_summary` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `investment_cases` ADD `case_type` text DEFAULT 'single_asset' NOT NULL;--> statement-breakpoint
ALTER TABLE `investment_cases` ADD `base_currency` text;
--> statement-breakpoint
UPDATE `investment_cases` SET `title` = `company` WHERE `title` IS NULL;
--> statement-breakpoint
INSERT INTO `case_instruments` (`id`,`case_id`,`symbol`,`name`,`role`,`added_at`,`removed_at`)
SELECT 'legacy-case-' || `id`,`id`,`symbol`,`company`,'primary',`created_at`,NULL FROM `investment_cases`;
--> statement-breakpoint
INSERT INTO `decision_legs` (`id`,`decision_id`,`symbol`,`company`,`action`,`sequence`,`target_weight`,`plan_price_min`,`plan_price_max`,`plan_quantity`,`execution_deadline`,`cancel_conditions`,`funding_leg_id`,`created_at`,`updated_at`)
SELECT 'legacy-leg-' || `id`,`id`,`symbol`,`company`,`action`,0,`target_weight`,`plan_price_min`,`plan_price_max`,`plan_quantity`,`execution_deadline`,`cancel_conditions`,NULL,`created_at`,`updated_at` FROM `decisions`;
--> statement-breakpoint
UPDATE `executions` SET `decision_leg_id` = 'legacy-leg-' || `decision_id` WHERE `decision_leg_id` IS NULL;
