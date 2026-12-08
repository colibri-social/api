CREATE TABLE "refused_writes" (
	"space" text NOT NULL,
	"author" text NOT NULL,
	"collection" text NOT NULL,
	"rkey" text NOT NULL,
	"reason" text NOT NULL,
	"refused_at" text NOT NULL,
	CONSTRAINT "refused_writes_space_author_collection_rkey_pk" PRIMARY KEY("space","author","collection","rkey")
);
