CREATE TABLE "blocked_hosts" (
	"host" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"labeled_at" text NOT NULL,
	"expires_at" text,
	"unblocked_at" text,
	"purged_at" text
);
