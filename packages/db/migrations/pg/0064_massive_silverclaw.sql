CREATE TABLE "actor_activities" (
	"did" text NOT NULL,
	"collection" text NOT NULL,
	"key" text NOT NULL,
	"party_id" text,
	"activity" jsonb NOT NULL,
	"expires_at" text NOT NULL,
	CONSTRAINT "actor_activities_did_collection_key_pk" PRIMARY KEY("did","collection","key")
);
--> statement-breakpoint
CREATE INDEX "actor_activities_expires_at_idx" ON "actor_activities" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "actor_activities_party_idx" ON "actor_activities" USING btree ("party_id","collection","key");