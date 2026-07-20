ALTER TABLE `executions` ADD `quote_currency` text;--> statement-breakpoint
ALTER TABLE `executions` ADD `settlement_currency` text;--> statement-breakpoint
ALTER TABLE `executions` ADD `settlement_amount` real;--> statement-breakpoint
ALTER TABLE `executions` ADD `settlement_fx_rate` real;--> statement-breakpoint
ALTER TABLE `executions` ADD `fees_currency` text;