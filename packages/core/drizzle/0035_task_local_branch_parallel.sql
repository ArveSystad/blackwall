ALTER TABLE `tasks` ADD `local_branch` text;--> statement-breakpoint
ALTER TABLE `tasks` ADD `parallel` integer DEFAULT false NOT NULL;