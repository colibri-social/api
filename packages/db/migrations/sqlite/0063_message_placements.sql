CREATE TABLE `message_placements` (
	`space` text NOT NULL,
	`placement` text NOT NULL,
	`subject_author` text NOT NULL,
	`subject_rkey` text NOT NULL,
	PRIMARY KEY(`space`, `placement`)
);
--> statement-breakpoint
CREATE INDEX `message_placements_subject_idx` ON `message_placements` (`space`,`subject_author`,`subject_rkey`);--> statement-breakpoint
ALTER TABLE `messages` ADD `placement` text DEFAULT '' NOT NULL;--> statement-breakpoint
UPDATE `messages` SET `placement` = `rkey`;--> statement-breakpoint
CREATE INDEX `messages_placement_idx` ON `messages` (`space`,`placement`);--> statement-breakpoint
ALTER TABLE `notifications` ADD `message_placement` text;