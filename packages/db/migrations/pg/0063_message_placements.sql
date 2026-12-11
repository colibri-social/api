CREATE TABLE "message_placements" (
	"space" text NOT NULL,
	"placement" text NOT NULL,
	"subject_author" text NOT NULL,
	"subject_rkey" text NOT NULL,
	CONSTRAINT "message_placements_space_placement_pk" PRIMARY KEY("space","placement")
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "placement" text;--> statement-breakpoint
UPDATE "messages" SET "placement" = "rkey";--> statement-breakpoint
ALTER TABLE "messages" ALTER COLUMN "placement" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "message_placement" text;--> statement-breakpoint
CREATE INDEX "message_placements_subject_idx" ON "message_placements" USING btree ("space","subject_author","subject_rkey");--> statement-breakpoint
CREATE INDEX "messages_placement_idx" ON "messages" USING btree ("space","placement");