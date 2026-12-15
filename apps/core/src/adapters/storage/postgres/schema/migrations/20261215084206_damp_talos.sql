CREATE TABLE "employee_archive_messages" (
	"id" text PRIMARY KEY NOT NULL,
	"archive_id" text NOT NULL,
	"app_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"conversation_label" text,
	"thread_id" text,
	"direction" text NOT NULL,
	"sender_display_name" text,
	"sent_at" timestamp with time zone NOT NULL,
	"text" text NOT NULL,
	"attachments" jsonb NOT NULL,
	"original_message_id" text NOT NULL,
	CONSTRAINT "employee_archive_messages_attachments_array" CHECK (jsonb_typeof("employee_archive_messages"."attachments") = 'array')
);
--> statement-breakpoint
CREATE TABLE "employee_archives" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"former_agent_id" text NOT NULL,
	"name" text NOT NULL,
	"deleted_at" timestamp with time zone NOT NULL,
	"deleted_by" text NOT NULL,
	"kinds_kept" jsonb NOT NULL,
	CONSTRAINT "employee_archives_kinds_kept_allowed" CHECK (jsonb_typeof("employee_archives"."kinds_kept") = 'array' AND "employee_archives"."kinds_kept" <@ '["conversations", "memory"]'::jsonb AND jsonb_array_length("employee_archives"."kinds_kept") > 0)
);
--> statement-breakpoint
ALTER TABLE "memory_item_embeddings" ADD COLUMN "agent_id" text;--> statement-breakpoint
ALTER TABLE "browser_profiles" ADD COLUMN "agent_folder" text;--> statement-breakpoint
ALTER TABLE "employee_archive_messages" ADD CONSTRAINT "employee_archive_messages_archive_id_employee_archives_id_fk" FOREIGN KEY ("archive_id") REFERENCES "public"."employee_archives"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_archive_messages" ADD CONSTRAINT "employee_archive_messages_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_archives" ADD CONSTRAINT "employee_archives_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "public"."apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_employee_archive_messages_conversation" ON "employee_archive_messages" USING btree ("archive_id","conversation_id","sent_at");--> statement-breakpoint
CREATE INDEX "idx_employee_archive_messages_app" ON "employee_archive_messages" USING btree ("app_id");--> statement-breakpoint
CREATE INDEX "idx_employee_archives_app_deleted" ON "employee_archives" USING btree ("app_id","deleted_at" DESC NULLS LAST,"id");