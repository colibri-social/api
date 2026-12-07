CREATE TABLE "message_pings" (
	"space" text NOT NULL,
	"message_author" text NOT NULL,
	"message_rkey" text NOT NULL,
	"recipient" text NOT NULL,
	"community" text NOT NULL,
	"pinged_at" text NOT NULL,
	CONSTRAINT "message_pings_space_message_author_message_rkey_recipient_pk" PRIMARY KEY("space","message_author","message_rkey","recipient")
);
--> statement-breakpoint
CREATE TABLE "notified_messages" (
	"space" text NOT NULL,
	"author" text NOT NULL,
	"rkey" text NOT NULL,
	"community" text NOT NULL,
	"indexed_at" text NOT NULL,
	CONSTRAINT "notified_messages_space_author_rkey_pk" PRIMARY KEY("space","author","rkey")
);
--> statement-breakpoint
CREATE INDEX "message_pings_community_idx" ON "message_pings" USING btree ("community");--> statement-breakpoint
CREATE INDEX "notified_messages_community_idx" ON "notified_messages" USING btree ("community");--> statement-breakpoint
INSERT INTO "notified_messages" ("space", "author", "rkey", "community", "indexed_at")
SELECT "space", "message_author", "message_rkey", MIN("community"), MIN("indexed_at")
FROM "notifications"
GROUP BY "space", "message_author", "message_rkey"
ON CONFLICT DO NOTHING;--> statement-breakpoint
INSERT INTO "message_pings" ("space", "message_author", "message_rkey", "recipient", "community", "pinged_at")
SELECT "space", "message_author", "message_rkey", "recipient", MIN("community"), MIN("indexed_at")
FROM "notifications"
WHERE "kind" IN ('mention', 'reply')
GROUP BY "space", "message_author", "message_rkey", "recipient"
ON CONFLICT DO NOTHING;
