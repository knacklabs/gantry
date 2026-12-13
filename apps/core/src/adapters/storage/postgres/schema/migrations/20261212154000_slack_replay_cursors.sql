CREATE TABLE "slack_replay_cursors" (
	"app_id" text NOT NULL,
	"connection_id" text NOT NULL,
	"raw_channel_id" text NOT NULL,
	"raw_thread_id" text NOT NULL,
	"verified_ts" text NOT NULL,
	CONSTRAINT "slack_replay_cursors_pk" PRIMARY KEY("app_id","connection_id","raw_channel_id","raw_thread_id"),
	CONSTRAINT "slack_replay_cursors_connection_length" CHECK (char_length("slack_replay_cursors"."connection_id") between 1 and 200),
	CONSTRAINT "slack_replay_cursors_channel_length" CHECK (char_length("slack_replay_cursors"."raw_channel_id") between 1 and 200),
	CONSTRAINT "slack_replay_cursors_thread_format" CHECK ("slack_replay_cursors"."raw_thread_id" = '' OR "slack_replay_cursors"."raw_thread_id" ~ '^[0-9]{1,20}([.][0-9]{1,20})?$'),
	CONSTRAINT "slack_replay_cursors_verified_format" CHECK ("slack_replay_cursors"."verified_ts" ~ '^[0-9]{1,20}([.][0-9]{1,20})?$')
);
--> statement-breakpoint
ALTER TABLE "slack_replay_cursors" ADD CONSTRAINT "slack_replay_cursors_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE cascade ON UPDATE no action;