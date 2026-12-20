CREATE TABLE `actor_activities` (
	`did` text NOT NULL,
	`collection` text NOT NULL,
	`key` text NOT NULL,
	`party_id` text,
	`activity` text NOT NULL,
	`expires_at` text NOT NULL,
	PRIMARY KEY(`did`, `collection`, `key`)
);
--> statement-breakpoint
CREATE INDEX `actor_activities_expires_at_idx` ON `actor_activities` (`expires_at`);--> statement-breakpoint
CREATE INDEX `actor_activities_party_idx` ON `actor_activities` (`party_id`,`collection`,`key`);