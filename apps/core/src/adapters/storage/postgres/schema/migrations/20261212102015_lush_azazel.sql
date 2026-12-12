ALTER TABLE "live_admission_work_items" ADD COLUMN "inbound_event_id" text;--> statement-breakpoint
ALTER TABLE "live_admission_work_items" ADD COLUMN "inbound_seq" bigint;--> statement-breakpoint
ALTER TABLE "live_admission_work_items" ADD COLUMN "inbound_provider_id" text;--> statement-breakpoint
ALTER TABLE "live_admission_work_items" ADD COLUMN "inbound_connection_id" text;--> statement-breakpoint
ALTER TABLE "live_admission_work_items" ADD COLUMN "inbound_raw_channel_id" text;--> statement-breakpoint
ALTER TABLE "live_admission_work_items" ADD COLUMN "inbound_raw_thread_id" text;