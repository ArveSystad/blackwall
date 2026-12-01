CREATE TABLE `exploration_messages` (
	`id` text PRIMARY KEY NOT NULL,
	`exploration_id` text NOT NULL,
	`role` text NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`actions` text DEFAULT '[]' NOT NULL,
	`session_id` text,
	`cli` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`exploration_id`) REFERENCES `explorations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `exploration_messages_exploration_idx` ON `exploration_messages` (`exploration_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `explorations` (
	`id` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`repo_ids` text DEFAULT '[]' NOT NULL,
	`unread` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
