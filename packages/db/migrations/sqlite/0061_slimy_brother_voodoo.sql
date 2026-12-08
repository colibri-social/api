CREATE TABLE `refused_writes` (
	`space` text NOT NULL,
	`author` text NOT NULL,
	`collection` text NOT NULL,
	`rkey` text NOT NULL,
	`reason` text NOT NULL,
	`refused_at` text NOT NULL,
	PRIMARY KEY(`space`, `author`, `collection`, `rkey`)
);
