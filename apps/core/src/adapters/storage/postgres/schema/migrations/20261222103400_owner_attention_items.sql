CREATE TABLE "owner_attention_items" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"kind" text NOT NULL,
	"agent_id" text,
	"conversation_id" text,
	"summary" text NOT NULL,
	"detail_json" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"dedupe_key" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "owner_attention_items_kind_allowed" CHECK ("owner_attention_items"."kind" IN ('access_refused', 'approval_not_delivered', 'credential_missing', 'internal_error')),
	CONSTRAINT "owner_attention_items_status_allowed" CHECK ("owner_attention_items"."status" IN ('open', 'resolved', 'dismissed')),
	CONSTRAINT "owner_attention_items_summary_length" CHECK (char_length("owner_attention_items"."summary") BETWEEN 1 AND 1000),
	CONSTRAINT "owner_attention_items_detail_json_object" CHECK (jsonb_typeof("owner_attention_items"."detail_json") = 'object'),
	CONSTRAINT "owner_attention_items_count_positive" CHECK ("owner_attention_items"."count" >= 1)
);
--> statement-breakpoint
ALTER TABLE "owner_attention_items" ADD CONSTRAINT "owner_attention_items_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "owner_attention_items_app_dedupe_unique" ON "owner_attention_items" USING btree ("app_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "idx_owner_attention_items_app_status_seen" ON "owner_attention_items" USING btree ("app_id","status","last_seen_at");