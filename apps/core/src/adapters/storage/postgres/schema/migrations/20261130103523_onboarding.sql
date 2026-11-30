CREATE TABLE "onboarding_operations" (
	"setup_id" text NOT NULL,
	"idempotency_key" text NOT NULL,
	"request_hash" text NOT NULL,
	"result_json" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_operations_setup_id_idempotency_key_pk" PRIMARY KEY("setup_id","idempotency_key"),
	CONSTRAINT "onboarding_operations_result_check" CHECK (jsonb_typeof("onboarding_operations"."result_json") = 'object')
);
--> statement-breakpoint
CREATE TABLE "onboarding_reminder_dismissals" (
	"setup_id" text NOT NULL,
	"person_id" text NOT NULL,
	"dismissed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "onboarding_reminder_dismissals_setup_id_person_id_pk" PRIMARY KEY("setup_id","person_id")
);
--> statement-breakpoint
CREATE TABLE "onboarding_setups" (
	"id" text PRIMARY KEY NOT NULL,
	"app_id" text NOT NULL,
	"agent_id" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"model_choice_fingerprint" text,
	"model_validation_fingerprint" text,
	"model_validation_version" integer,
	"workspace_choice_fingerprint" text,
	"workspace_version" integer,
	"provider_account_id" text,
	"assignment_choice_fingerprint" text,
	"assignment_version" integer,
	"conversation_id" text,
	"installation_id" text,
	"installation_created_by_onboarding" boolean DEFAULT false NOT NULL,
	"approver_person_id" text,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_setups_version_check" CHECK ("onboarding_setups"."version" > 0),
	CONSTRAINT "onboarding_setups_validation_check" CHECK (("onboarding_setups"."model_validation_version" IS NULL AND "onboarding_setups"."model_validation_fingerprint" IS NULL) OR ("onboarding_setups"."model_validation_version" IS NOT NULL AND "onboarding_setups"."model_validation_fingerprint" IS NOT NULL AND "onboarding_setups"."model_validation_version" BETWEEN 1 AND "onboarding_setups"."version")),
	CONSTRAINT "onboarding_setups_workspace_check" CHECK (("onboarding_setups"."workspace_version" IS NULL AND "onboarding_setups"."workspace_choice_fingerprint" IS NULL) OR ("onboarding_setups"."workspace_version" IS NOT NULL AND "onboarding_setups"."workspace_choice_fingerprint" IS NOT NULL AND "onboarding_setups"."workspace_version" BETWEEN 1 AND "onboarding_setups"."version")),
	CONSTRAINT "onboarding_setups_assignment_check" CHECK (("onboarding_setups"."assignment_version" IS NULL AND "onboarding_setups"."assignment_choice_fingerprint" IS NULL) OR ("onboarding_setups"."installation_id" IS NOT NULL AND "onboarding_setups"."assignment_version" IS NOT NULL AND "onboarding_setups"."assignment_choice_fingerprint" IS NOT NULL AND "onboarding_setups"."assignment_version" BETWEEN 1 AND "onboarding_setups"."version"))
);
--> statement-breakpoint
CREATE TABLE "onboarding_verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"setup_id" text NOT NULL,
	"setup_version" integer NOT NULL,
	"challenge_hash" text NOT NULL,
	"agent_id" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"conversation_id" text NOT NULL,
	"thread_id" text,
	"inbound_message_id" text,
	"outbound_message_id" text,
	"run_id" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"projection_status" text DEFAULT 'pending' NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"satisfied_at" timestamp with time zone,
	"projected_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "onboarding_verifications_version_check" CHECK ("onboarding_verifications"."setup_version" > 0),
	CONSTRAINT "onboarding_verifications_expiry_check" CHECK ("onboarding_verifications"."expires_at" > "onboarding_verifications"."created_at"),
	CONSTRAINT "onboarding_verifications_status_check" CHECK ("onboarding_verifications"."status" IN ('pending', 'inbound_received', 'satisfied', 'completed', 'expired', 'invalidated')),
	CONSTRAINT "onboarding_verifications_projection_check" CHECK ("onboarding_verifications"."projection_status" IN ('pending', 'failed', 'applied'))
);
--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "run_id" text;--> statement-breakpoint
ALTER TABLE "onboarding_operations" ADD CONSTRAINT "onboarding_operations_setup_id_onboarding_setups_id_fk" FOREIGN KEY ("setup_id") REFERENCES "onboarding_setups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_reminder_dismissals" ADD CONSTRAINT "onboarding_reminder_dismissals_setup_id_onboarding_setups_id_fk" FOREIGN KEY ("setup_id") REFERENCES "onboarding_setups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_reminder_dismissals" ADD CONSTRAINT "onboarding_reminder_dismissals_person_id_users_id_fk" FOREIGN KEY ("person_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_setups" ADD CONSTRAINT "onboarding_setups_app_id_apps_id_fk" FOREIGN KEY ("app_id") REFERENCES "apps"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_setups" ADD CONSTRAINT "onboarding_setups_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_setups" ADD CONSTRAINT "onboarding_setups_provider_account_id_provider_accounts_id_fk" FOREIGN KEY ("provider_account_id") REFERENCES "provider_accounts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_setups" ADD CONSTRAINT "onboarding_setups_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_setups" ADD CONSTRAINT "onboarding_setups_installation_id_conversation_installs_id_fk" FOREIGN KEY ("installation_id") REFERENCES "conversation_installs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_setups" ADD CONSTRAINT "onboarding_setups_approver_person_id_users_id_fk" FOREIGN KEY ("approver_person_id") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_verifications" ADD CONSTRAINT "onboarding_verifications_setup_id_onboarding_setups_id_fk" FOREIGN KEY ("setup_id") REFERENCES "onboarding_setups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_verifications" ADD CONSTRAINT "onboarding_verifications_agent_id_agents_id_fk" FOREIGN KEY ("agent_id") REFERENCES "agents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_verifications" ADD CONSTRAINT "onboarding_verifications_provider_account_id_provider_accounts_id_fk" FOREIGN KEY ("provider_account_id") REFERENCES "provider_accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_verifications" ADD CONSTRAINT "onboarding_verifications_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_verifications" ADD CONSTRAINT "onboarding_verifications_thread_id_conversation_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "conversation_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_verifications" ADD CONSTRAINT "onboarding_verifications_inbound_message_id_messages_id_fk" FOREIGN KEY ("inbound_message_id") REFERENCES "messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_verifications" ADD CONSTRAINT "onboarding_verifications_outbound_message_id_messages_id_fk" FOREIGN KEY ("outbound_message_id") REFERENCES "messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "onboarding_verifications" ADD CONSTRAINT "onboarding_verifications_run_id_agent_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "agent_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_onboarding_reminder_dismissals_person" ON "onboarding_reminder_dismissals" USING btree ("person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_onboarding_setups_app_unique" ON "onboarding_setups" USING btree ("app_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_setups_agent" ON "onboarding_setups" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_setups_account" ON "onboarding_setups" USING btree ("provider_account_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_setups_conversation" ON "onboarding_setups" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_setups_installation" ON "onboarding_setups" USING btree ("installation_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_setups_approver" ON "onboarding_setups" USING btree ("approver_person_id");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_onboarding_verifications_challenge_unique" ON "onboarding_verifications" USING btree ("challenge_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_onboarding_verifications_active_unique" ON "onboarding_verifications" USING btree ("setup_id") WHERE "onboarding_verifications"."status" IN ('pending', 'inbound_received', 'satisfied');--> statement-breakpoint
CREATE INDEX "idx_onboarding_verifications_latest" ON "onboarding_verifications" USING btree ("setup_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_onboarding_verifications_agent" ON "onboarding_verifications" USING btree ("agent_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_verifications_account" ON "onboarding_verifications" USING btree ("provider_account_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_verifications_conversation" ON "onboarding_verifications" USING btree ("conversation_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_verifications_thread" ON "onboarding_verifications" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_verifications_inbound" ON "onboarding_verifications" USING btree ("inbound_message_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_verifications_outbound" ON "onboarding_verifications" USING btree ("outbound_message_id");--> statement-breakpoint
CREATE INDEX "idx_onboarding_verifications_run" ON "onboarding_verifications" USING btree ("run_id");
--> statement-breakpoint
-- FK SET NULL must also retire the dependent choice pair, even for callers outside onboarding.
CREATE FUNCTION onboarding_invalidate_deleted_choices() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.provider_account_id IS NOT NULL AND NEW.provider_account_id IS NULL THEN
    NEW.workspace_version := NULL;
    NEW.workspace_choice_fingerprint := NULL;
    NEW.conversation_id := NULL;
    NEW.installation_id := NULL;
    NEW.approver_person_id := NULL;
  END IF;
  IF OLD.conversation_id IS NOT NULL AND NEW.conversation_id IS NULL THEN
    NEW.installation_id := NULL;
    NEW.approver_person_id := NULL;
  END IF;
  IF (OLD.provider_account_id IS NOT NULL AND NEW.provider_account_id IS NULL)
    OR (OLD.conversation_id IS NOT NULL AND NEW.conversation_id IS NULL)
    OR (OLD.installation_id IS NOT NULL AND NEW.installation_id IS NULL)
    OR (OLD.approver_person_id IS NOT NULL AND NEW.approver_person_id IS NULL) THEN
    NEW.assignment_version := NULL;
    NEW.assignment_choice_fingerprint := NULL;
    IF NEW.installation_id IS NULL THEN
      NEW.installation_created_by_onboarding := false;
      NEW.approver_person_id := NULL;
    END IF;
    NEW.completed_at := NULL;
    NEW.version := GREATEST(NEW.version, OLD.version + 1);
    NEW.updated_at := clock_timestamp();
    EXECUTE format(
      'UPDATE %I.onboarding_verifications SET status = ''invalidated'', updated_at = $2 WHERE setup_id = $1 AND status IN (''pending'', ''inbound_received'', ''satisfied'')',
      TG_TABLE_SCHEMA
    ) USING OLD.id, NEW.updated_at;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER onboarding_invalidate_deleted_choices
BEFORE UPDATE OF provider_account_id, conversation_id, installation_id, approver_person_id
ON onboarding_setups FOR EACH ROW EXECUTE FUNCTION onboarding_invalidate_deleted_choices();
