CREATE INDEX "messages_author_rkey_idx" ON "messages" USING btree ("author","rkey");--> statement-breakpoint
CREATE INDEX "reactions_author_rkey_idx" ON "reactions" USING btree ("author","rkey");--> statement-breakpoint
DROP INDEX "messages_author_idx";