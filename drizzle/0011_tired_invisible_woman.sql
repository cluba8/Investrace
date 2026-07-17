CREATE TABLE `agent_access_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`label` text NOT NULL,
	`token_hash` text NOT NULL,
	`scopes_json` text NOT NULL,
	`created_at` text NOT NULL,
	`last_used_at` text,
	`revoked_at` text
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_tokens_hash_idx` ON `agent_access_tokens` (`token_hash`);--> statement-breakpoint
CREATE INDEX `agent_tokens_user_created_idx` ON `agent_access_tokens` (`user_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `agent_pairing_sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`device_code_hash` text NOT NULL,
	`user_code` text NOT NULL,
	`client_id` text NOT NULL,
	`label` text NOT NULL,
	`requested_scopes_json` text NOT NULL,
	`status` text NOT NULL,
	`expires_at` text NOT NULL,
	`approved_at` text,
	`consumed_at` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_pairing_device_code_idx` ON `agent_pairing_sessions` (`device_code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `agent_pairing_user_code_idx` ON `agent_pairing_sessions` (`user_code`);--> statement-breakpoint
CREATE INDEX `agent_pairing_status_expires_idx` ON `agent_pairing_sessions` (`status`,`expires_at`);