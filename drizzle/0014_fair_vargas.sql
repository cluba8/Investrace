CREATE TABLE `current_portfolio_states` (
	`user_id` text PRIMARY KEY NOT NULL,
	`portfolio_json` text NOT NULL,
	`updated_at` text NOT NULL,
	`quotes_updated_at` text
);
