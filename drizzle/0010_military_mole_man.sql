CREATE TABLE `agent_api_requests` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`client_id` text NOT NULL,
	`operation` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`request_hash` text NOT NULL,
	`decision_id` text,
	`response_json` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`decision_id`) REFERENCES `decisions`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_requests_user_idempotency_idx` ON `agent_api_requests` (`user_id`,`idempotency_key`);--> statement-breakpoint
CREATE INDEX `agent_requests_user_created_idx` ON `agent_api_requests` (`user_id`,`created_at`);