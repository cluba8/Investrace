ALTER TABLE `decisions` ADD `plan_price_min` real;--> statement-breakpoint
ALTER TABLE `decisions` ADD `plan_price_max` real;--> statement-breakpoint
ALTER TABLE `decisions` ADD `plan_quantity` real;--> statement-breakpoint
ALTER TABLE `decisions` ADD `execution_deadline` text;--> statement-breakpoint
ALTER TABLE `decisions` ADD `cancel_conditions` text DEFAULT '' NOT NULL;--> statement-breakpoint
ALTER TABLE `reviews` ADD `next_action` text DEFAULT 'observe' NOT NULL;