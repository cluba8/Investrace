CREATE TABLE `fx_rate_cache` (
	`id` text PRIMARY KEY NOT NULL,
	`usd_per_usd` real NOT NULL,
	`cny_per_usd` real NOT NULL,
	`hkd_per_usd` real NOT NULL,
	`quote_as_of` text NOT NULL,
	`source` text NOT NULL,
	`fetched_at` text NOT NULL
);
