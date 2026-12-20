PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_read_cursors` (
	`did` text NOT NULL,
	`community` text NOT NULL,
	`channel` text NOT NULL,
	`cursor` text NOT NULL,
	PRIMARY KEY(`did`, `community`, `channel`)
);
--> statement-breakpoint
INSERT INTO `__new_read_cursors`("did", "community", "channel", "cursor") SELECT "did", "community", "channel", "cursor" FROM `read_cursors`;--> statement-breakpoint
DROP TABLE `read_cursors`;--> statement-breakpoint
ALTER TABLE `__new_read_cursors` RENAME TO `read_cursors`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `read_cursors_did_idx` ON `read_cursors` (`did`);