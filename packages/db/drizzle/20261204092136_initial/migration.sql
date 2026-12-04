CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE TYPE "artifact_kind" AS ENUM('diff', 'checks', 'preview', 'raw_log', 'visual_preview', 'ai_review');--> statement-breakpoint
CREATE TYPE "approval_kind" AS ENUM('merge_diff', 'shell_command', 'external_action', 'human_takeover', 'agent_question', 'plan_review');--> statement-breakpoint
CREATE TYPE "approval_source" AS ENUM('run', 'terminal_hook');--> statement-breakpoint
CREATE TYPE "approval_status" AS ENUM('pending', 'approved', 'rejected', 'expired', 'resolved_locally');--> statement-breakpoint
CREATE TYPE "approval_rule_effect" AS ENUM('allow', 'block');--> statement-breakpoint
CREATE TYPE "approval_target_kind" AS ENUM('tool', 'command', 'domain');--> statement-breakpoint
CREATE TYPE "approval_mode" AS ENUM('ask', 'auto', 'never');--> statement-breakpoint
CREATE TYPE "bot_message_failure" AS ENUM('spending_limit_reached', 'loop_limit_reached');--> statement-breakpoint
CREATE TYPE "message_kind" AS ENUM('text', 'run_card', 'approval_card', 'routine_report', 'checkpoint_restore', 'subagent_result', 'external_question');--> statement-breakpoint
CREATE TYPE "message_role" AS ENUM('user', 'assistant', 'system');--> statement-breakpoint
CREATE TYPE "routine_mode" AS ENUM('in_chat', 'alongside');--> statement-breakpoint
CREATE TYPE "bot_runtime_mode" AS ENUM('runner_executor', 'cloud_pi');--> statement-breakpoint
CREATE TYPE "channel_provider" AS ENUM('telegram', 'slack', 'discord', 'feishu');--> statement-breakpoint
CREATE TYPE "cloud_turn_status" AS ENUM('queued', 'running', 'complete', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "file_kind" AS ENUM('attachment', 'artifact_blob', 'preview_asset');--> statement-breakpoint
CREATE TYPE "workspace_role" AS ENUM('member', 'maintainer', 'owner');--> statement-breakpoint
CREATE TYPE "project_kind" AS ENUM('git', 'directory');--> statement-breakpoint
CREATE TYPE "merge_strategy" AS ENUM('squash', 'rebase', 'merge');--> statement-breakpoint
CREATE TYPE "runner_kind" AS ENUM('local', 'sandbox');--> statement-breakpoint
CREATE TYPE "task_status" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TYPE "memory_scope" AS ENUM('bot', 'workspace');--> statement-breakpoint
CREATE TYPE "skill_availability" AS ENUM('all_workspaces', 'selected');--> statement-breakpoint
CREATE TYPE "memory_suggestion_status" AS ENUM('pending', 'accepted', 'dismissed');--> statement-breakpoint
CREATE TYPE "memory_suggestion_target" AS ENUM('memory', 'skill');--> statement-breakpoint
CREATE TYPE "run_delivery_mode" AS ENUM('squash', 'keep_branch');--> statement-breakpoint
CREATE TYPE "bot_dispatch_source" AS ENUM('user', 'external', 'routine', 'webhook');--> statement-breakpoint
CREATE TYPE "run_error_code" AS ENUM('executor_failed', 'timeout', 'runner_lost', 'binding_invalid', 'merge_conflict', 'checkout_dirty', 'not_on_default_branch', 'checkpoint_invalid', 'checkpoint_failed', 'merge_strategy_unsupported', 'protocol_incompatible', 'stale_head', 'truncated_diff_unconfirmed', 'invalid_run_transition');--> statement-breakpoint
CREATE TYPE "run_flow_mode" AS ENUM('run', 'analyze_then_do', 'wait_for_go');--> statement-breakpoint
CREATE TYPE "run_input_kind" AS ENUM('steer', 'queue');--> statement-breakpoint
CREATE TYPE "checkpoint_restore_status" AS ENUM('pending', 'restored', 'failed');--> statement-breakpoint
CREATE TYPE "run_review_side" AS ENUM('old', 'new');--> statement-breakpoint
CREATE TYPE "run_status" AS ENUM('queued', 'dispatching', 'running', 'cancelling', 'awaiting_review', 'merging', 'merged', 'completed', 'rejected', 'failed', 'cancelled');--> statement-breakpoint
CREATE TYPE "sandbox_provider" AS ENUM('docker', 'fly');--> statement-breakpoint
CREATE TYPE "sandbox_scope" AS ENUM('team', 'private');--> statement-breakpoint
CREATE TYPE "sandbox_state" AS ENUM('suspended', 'starting', 'running', 'failed');--> statement-breakpoint
CREATE TYPE "mcp_availability" AS ENUM('all_workspaces', 'selected');--> statement-breakpoint
CREATE TYPE "mcp_invocation_state" AS ENUM('pending', 'started', 'complete', 'failed');--> statement-breakpoint
CREATE TYPE "mcp_transport" AS ENUM('streamable_http', 'sse');--> statement-breakpoint
CREATE TYPE "settings_approval_mode" AS ENUM('ask', 'auto', 'never');--> statement-breakpoint
CREATE TYPE "settings_thinking_level" AS ENUM('off', 'low', 'medium', 'high');--> statement-breakpoint
CREATE TYPE "provider_credential_kind" AS ENUM('openai', 'openai_compatible', 'anthropic');--> statement-breakpoint
CREATE TYPE "webhook_delivery_status" AS ENUM('accepted', 'ignored', 'failed');--> statement-breakpoint
CREATE TYPE "webhook_provider" AS ENUM('github', 'sentry', 'generic', 'linear', 'jira');--> statement-breakpoint
CREATE TYPE "issue_provider" AS ENUM('github', 'linear', 'jira');--> statement-breakpoint
CREATE TYPE "notification_kind" AS ENUM('approval_pending', 'run_completed', 'run_failed', 'routine_report', 'budget_alert');--> statement-breakpoint
CREATE TYPE "prompt_snippet_scope" AS ENUM('personal', 'workspace');--> statement-breakpoint
CREATE TYPE "billing_plan_code" AS ENUM('free', 'pro', 'team');--> statement-breakpoint
CREATE TYPE "billing_source" AS ENUM('byok', 'hosted');--> statement-breakpoint
CREATE TYPE "billing_state" AS ENUM('active', 'past_due', 'canceled', 'trialing');--> statement-breakpoint
CREATE TYPE "credit_kind" AS ENUM('monthly', 'timed', 'top_up');--> statement-breakpoint
CREATE TABLE "approval_rules" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"target_kind" "approval_target_kind" NOT NULL,
	"target_value" text NOT NULL,
	"target_key" text NOT NULL,
	"effect" "approval_rule_effect" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "approvals" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid,
	"run_id" uuid,
	"kind" "approval_kind" NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "approval_status" DEFAULT 'pending'::"approval_status" NOT NULL,
	"request_id" uuid,
	"source" "approval_source" DEFAULT 'run'::"approval_source" NOT NULL,
	"terminal_runner_id" uuid,
	"terminal_meta" jsonb,
	"terminal_concurrent" boolean DEFAULT false NOT NULL,
	"terminal_claimed_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"note" text,
	"answers" jsonb
);
--> statement-breakpoint
CREATE TABLE "project_path_rules" (
	"id" uuid PRIMARY KEY,
	"project_id" uuid NOT NULL,
	"glob_pattern" text NOT NULL,
	"min_approver_role" text NOT NULL,
	"require_manual_ask" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_path_rules_role_check" CHECK ("min_approver_role" in ('maintainer', 'owner'))
);
--> statement-breakpoint
CREATE TABLE "accounts" (
	"id" uuid PRIMARY KEY,
	"account_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"user_id" uuid NOT NULL,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"password" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "device_codes" (
	"id" uuid PRIMARY KEY,
	"device_code" text NOT NULL UNIQUE,
	"user_code" text NOT NULL UNIQUE,
	"user_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"last_polled_at" timestamp with time zone,
	"polling_interval" integer,
	"client_id" text,
	"scope" text,
	"runner_name" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "passkeys" (
	"id" uuid PRIMARY KEY,
	"name" text,
	"public_key" text NOT NULL,
	"user_id" uuid NOT NULL,
	"credential_id" text NOT NULL UNIQUE,
	"counter" integer NOT NULL,
	"device_type" text NOT NULL,
	"backed_up" boolean NOT NULL,
	"transports" text,
	"created_at" timestamp with time zone,
	"aaguid" text
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" uuid PRIMARY KEY,
	"token" text NOT NULL UNIQUE,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"user_id" uuid NOT NULL
);
--> statement-breakpoint
CREATE TABLE "two_factors" (
	"id" uuid PRIMARY KEY,
	"secret" text NOT NULL,
	"backup_codes" text NOT NULL,
	"user_id" uuid NOT NULL,
	"verified" boolean DEFAULT true,
	"failed_verification_count" integer DEFAULT 0,
	"locked_until" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY,
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"frozen_at" timestamp with time zone,
	"email_verified" boolean NOT NULL,
	"two_factor_enabled" boolean DEFAULT false NOT NULL,
	"image" text,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" uuid PRIMARY KEY,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bots" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"role_prompt" text NOT NULL,
	"default_project_id" uuid,
	"sandbox_computer_id" uuid,
	"default_executor" text NOT NULL,
	"default_model" text,
	"required_labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"runtime_mode" "bot_runtime_mode" DEFAULT 'runner_executor'::"bot_runtime_mode" NOT NULL,
	"preferred_runner_id" uuid,
	"approval_mode" "approval_mode" DEFAULT 'ask'::"approval_mode" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"pinned_at" timestamp with time zone,
	"snoozed_until" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY,
	"bot_id" uuid NOT NULL,
	"role" "message_role" NOT NULL,
	"kind" "message_kind" NOT NULL,
	"content" text NOT NULL,
	"executor" text,
	"model" text,
	"failure_code" "bot_message_failure",
	"file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"run_id" uuid,
	"project_id" uuid,
	"approval_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "routines" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"name" text NOT NULL,
	"cron" text NOT NULL,
	"timezone" text NOT NULL,
	"prompt" text NOT NULL,
	"mode" "routine_mode" NOT NULL,
	"ends_at" timestamp with time zone,
	"only_notify_on_change" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"next_run_at" timestamp with time zone,
	"last_run_at" timestamp with time zone,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "channel_bindings" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"provider" "channel_provider" NOT NULL,
	"chat_id" text NOT NULL,
	"actor_id" text NOT NULL,
	"authorized_user_id" uuid,
	"label" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_link_challenges" (
	"code_hash" text PRIMARY KEY,
	"provider" "channel_provider" DEFAULT 'telegram'::"channel_provider" NOT NULL,
	"owner_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_outbox" (
	"id" uuid PRIMARY KEY,
	"binding_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"text" text NOT NULL,
	"approval_id" uuid,
	"sent_message_id" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "channel_update_receipts" (
	"provider" "channel_provider",
	"update_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "channel_update_receipts_pkey" PRIMARY KEY("provider","update_id")
);
--> statement-breakpoint
CREATE TABLE "cloud_turns" (
	"id" uuid PRIMARY KEY,
	"reply_id" uuid UNIQUE,
	"bot_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"routine_id" uuid,
	"source" "bot_dispatch_source" NOT NULL,
	"content" text NOT NULL,
	"project_id" uuid,
	"isolated" boolean DEFAULT false NOT NULL,
	"channel_binding_id" uuid,
	"guest_question" boolean DEFAULT false NOT NULL,
	"status" "cloud_turn_status" DEFAULT 'queued'::"cloud_turn_status" NOT NULL,
	"started_at" timestamp with time zone,
	"claim_id" uuid,
	"dispatch_prompt" text,
	"dispatch_allowed" boolean DEFAULT true NOT NULL,
	"approval_id" uuid UNIQUE,
	"run_id" uuid UNIQUE
);
--> statement-breakpoint
CREATE TABLE "account_file_deletions" (
	"storage_key" text PRIMARY KEY,
	"retry_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "files" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"uploader_id" uuid,
	"filename" text NOT NULL,
	"mime_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL UNIQUE,
	"kind" "file_kind" NOT NULL,
	"run_id" uuid,
	"artifact_kind" "artifact_kind",
	"expires_at" timestamp with time zone,
	"purge_retry_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "files_run_artifact_key" UNIQUE("run_id","artifact_kind"),
	CONSTRAINT "files_positive_size" CHECK ("size_bytes" > 0),
	CONSTRAINT "files_artifact_scope" CHECK (("kind" = 'artifact_blob' AND "run_id" IS NOT NULL AND "artifact_kind" IS NOT NULL) OR ("kind" = 'attachment' AND "run_id" IS NULL AND "artifact_kind" IS NULL) OR ("kind"::text = 'preview_asset' AND "run_id" IS NOT NULL AND "artifact_kind" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "runner_project_bindings" (
	"runner_id" uuid,
	"project_id" uuid,
	"local_path" text NOT NULL,
	CONSTRAINT "runner_project_bindings_pkey" PRIMARY KEY("runner_id","project_id")
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"kind" "project_kind" DEFAULT 'git'::"project_kind" NOT NULL,
	"name" text NOT NULL,
	"repo_url" text,
	"default_branch" text,
	"required_labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"merge_strategy" "merge_strategy" DEFAULT 'squash'::"merge_strategy" NOT NULL,
	"default_model" text,
	"default_approval_mode" "approval_mode",
	"reviewer_bot_id" uuid
);
--> statement-breakpoint
CREATE TABLE "runner_tokens" (
	"id" uuid PRIMARY KEY,
	"runner_id" uuid NOT NULL UNIQUE,
	"token_hash" text NOT NULL UNIQUE,
	"token_prefix" text NOT NULL,
	"revoked_at" timestamp with time zone,
	"frozen_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "runners" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"registered_by_user_id" uuid,
	"kind" "runner_kind" DEFAULT 'local'::"runner_kind" NOT NULL,
	"labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"capabilities" jsonb,
	"last_seen_at" timestamp with time zone,
	"connection_id" uuid,
	"away" boolean DEFAULT false NOT NULL,
	"disconnected_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "tasks" (
	"id" uuid PRIMARY KEY,
	"project_id" uuid NOT NULL,
	"title" text NOT NULL,
	"prompt" text NOT NULL,
	"file_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"required_labels" text[] DEFAULT '{}'::text[] NOT NULL,
	"status" "task_status" DEFAULT 'open'::"task_status" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_invitations" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"email" text NOT NULL,
	"role" "workspace_role" NOT NULL,
	"token_hash" text NOT NULL,
	"invited_by" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"accepted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_invitations_role_check" CHECK ("role" in ('maintainer', 'member'))
);
--> statement-breakpoint
CREATE TABLE "workspace_members" (
	"workspace_id" uuid,
	"user_id" uuid,
	"role" "workspace_role" NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "workspace_members_pkey" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
CREATE TABLE "workspaces" (
	"id" uuid PRIMARY KEY,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_personal" boolean DEFAULT false NOT NULL
);
--> statement-breakpoint
CREATE TABLE "memories" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid,
	"scope" "memory_scope" NOT NULL,
	"content" text NOT NULL,
	"source_message_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "memory_scope_matches_bot" CHECK (("scope" = 'bot') = ("bot_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "memory_suggestions" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid,
	"bot_id" uuid,
	"source_run_id" uuid NOT NULL,
	"suggested_content" text NOT NULL,
	"target_kind" "memory_suggestion_target" NOT NULL,
	"status" "memory_suggestion_status" DEFAULT 'pending'::"memory_suggestion_status" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "skill_workspaces" (
	"skill_id" uuid,
	"workspace_id" uuid,
	CONSTRAINT "skill_workspaces_pkey" PRIMARY KEY("skill_id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE "skills" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"availability" "skill_availability" DEFAULT 'selected'::"skill_availability" NOT NULL,
	"instructions" text NOT NULL,
	"created_by_bot_id" uuid,
	CONSTRAINT "bot_skills_workspace_only" CHECK ("created_by_bot_id" is null or "availability" = 'selected')
);
--> statement-breakpoint
CREATE TABLE "push_tokens" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"locale" text DEFAULT 'en' NOT NULL,
	"run_progress" boolean DEFAULT false NOT NULL,
	"token" text NOT NULL UNIQUE,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_tokens_platform" CHECK ("platform" in ('ios', 'android')),
	CONSTRAINT "push_tokens_locale" CHECK ("locale" in ('en', 'zh'))
);
--> statement-breakpoint
CREATE TABLE "artifacts" (
	"run_id" uuid,
	"kind" "artifact_kind",
	"content" text NOT NULL,
	"file_id" uuid,
	"truncated" boolean DEFAULT false NOT NULL,
	CONSTRAINT "artifacts_pkey" PRIMARY KEY("run_id","kind"),
	CONSTRAINT "artifact_max_bytes" CHECK (octet_length("content") <= 2097152)
);
--> statement-breakpoint
CREATE TABLE "events" (
	"run_id" uuid,
	"seq" integer,
	"kind" text NOT NULL,
	"payload" jsonb,
	CONSTRAINT "events_pkey" PRIMARY KEY("run_id","seq"),
	CONSTRAINT "positive_event_seq" CHECK ("seq" > 0)
);
--> statement-breakpoint
CREATE TABLE "run_inputs" (
	"id" uuid PRIMARY KEY,
	"run_id" uuid NOT NULL,
	"author_user_id" uuid,
	"kind" "run_input_kind" NOT NULL,
	"message" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"received_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "run_review_comments" (
	"id" uuid PRIMARY KEY,
	"run_id" uuid NOT NULL,
	"author_user_id" uuid,
	"file_path" text NOT NULL,
	"line_start" integer NOT NULL,
	"line_end" integer NOT NULL,
	"side" "run_review_side" NOT NULL,
	"body" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_review_comments_line_range" CHECK ("line_start" > 0 and "line_end" >= "line_start")
);
--> statement-breakpoint
CREATE TABLE "runs" (
	"id" uuid PRIMARY KEY,
	"task_id" uuid NOT NULL,
	"bot_id" uuid,
	"message_id" uuid,
	"parent_message_id" uuid,
	"subagent_label" text,
	"conflict_resolution" boolean DEFAULT false NOT NULL,
	"routine_id" uuid,
	"sandbox_computer_id" uuid,
	"dispatch_source" "bot_dispatch_source",
	"parent_run_id" uuid,
	"runner_id" uuid,
	"executor" text NOT NULL,
	"flow_mode" "run_flow_mode" DEFAULT 'run'::"run_flow_mode" NOT NULL,
	"executor_profile" text,
	"preferred_runner_id" uuid,
	"model" text,
	"branch" text,
	"base_sha" text,
	"head_sha" text,
	"changed_files" text[],
	"merged_sha" text,
	"delivery_mode" "run_delivery_mode" DEFAULT 'squash'::"run_delivery_mode" NOT NULL,
	"merge_strategy" "merge_strategy" DEFAULT 'squash'::"merge_strategy" NOT NULL,
	"issue_transition_revision" uuid,
	"checkpoint_sha" text,
	"checkpoint_restore_status" "checkpoint_restore_status",
	"checkpoint_restore_branch" text,
	"checkpoint_restore_error" "run_error_code",
	"status" "run_status" DEFAULT 'queued'::"run_status" NOT NULL,
	"feedback" text,
	"summary" text,
	"error_code" "run_error_code",
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"dispatch_deadline" timestamp with time zone,
	"acked_seq" integer DEFAULT 0 NOT NULL,
	"timings" jsonb
);
--> statement-breakpoint
CREATE TABLE "sandbox_billing_leases" (
	"computer_id" uuid PRIMARY KEY,
	"reservation_id" uuid NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sandbox_computers" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid,
	"runner_id" uuid NOT NULL UNIQUE,
	"scope" "sandbox_scope" NOT NULL,
	"name" text NOT NULL,
	"provider" "sandbox_provider" DEFAULT 'docker'::"sandbox_provider" NOT NULL,
	"state" "sandbox_state" DEFAULT 'suspended'::"sandbox_state" NOT NULL,
	"last_active_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sandbox_scope_bot_check" CHECK (("scope" = 'private') = ("bot_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "sandbox_removals" (
	"id" uuid PRIMARY KEY,
	"runner_id" uuid NOT NULL,
	"provider" "sandbox_provider" NOT NULL,
	"retry_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bot_capabilities" (
	"bot_id" uuid,
	"server_id" uuid,
	CONSTRAINT "bot_capabilities_pkey" PRIMARY KEY("bot_id","server_id")
);
--> statement-breakpoint
CREATE TABLE "connections" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"server_id" uuid NOT NULL UNIQUE,
	"provider" text NOT NULL,
	"account_label" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_invocations" (
	"turn_id" uuid PRIMARY KEY,
	"server_id" uuid NOT NULL,
	"server_url" text NOT NULL,
	"approval_id" uuid UNIQUE,
	"tool" text NOT NULL,
	"parameters" jsonb NOT NULL,
	"status" "mcp_invocation_state" NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mcp_server_workspaces" (
	"server_id" uuid,
	"workspace_id" uuid,
	CONSTRAINT "mcp_server_workspaces_pkey" PRIMARY KEY("server_id","workspace_id")
);
--> statement-breakpoint
CREATE TABLE "mcp_servers" (
	"id" uuid PRIMARY KEY,
	"owner_id" uuid NOT NULL,
	"name" text NOT NULL,
	"endpoint_url" text NOT NULL,
	"transport" "mcp_transport" NOT NULL,
	"availability" "mcp_availability" NOT NULL,
	"encrypted_headers" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_credentials" (
	"id" uuid PRIMARY KEY,
	"owner_id" uuid NOT NULL,
	"provider" "provider_credential_kind" NOT NULL,
	"label" text NOT NULL,
	"base_url" text,
	"encrypted_api_key" text NOT NULL,
	"key_hint" text NOT NULL,
	"input_cents_per_million" integer NOT NULL,
	"output_cents_per_million" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_ledger" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"bot_id" uuid,
	"run_id" uuid,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"reasoning_tokens" integer DEFAULT 0 NOT NULL,
	"billing_source" "billing_source" DEFAULT 'byok'::"billing_source" NOT NULL,
	"sandbox_seconds" integer DEFAULT 0 NOT NULL,
	"storage_bytes" bigint DEFAULT 0 NOT NULL,
	"estimated_microcents" bigint NOT NULL,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "usage_ledger_nonnegative" CHECK ("estimated_microcents" >= 0 and "input_tokens" >= 0 and "output_tokens" >= 0),
	CONSTRAINT "usage_ledger_metered_counters" CHECK (least("cache_read_tokens", "cache_write_tokens", "reasoning_tokens", "sandbox_seconds", "storage_bytes") >= 0)
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"user_id" uuid PRIMARY KEY,
	"credential_id" uuid,
	"default_model" text,
	"default_thinking_level" "settings_thinking_level",
	"default_approval_mode" "settings_approval_mode",
	"daily_spend_limit_cents" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"monthly_spend_limit_cents" integer,
	"quiet_hours_start" text,
	"quiet_hours_end" text,
	"quiet_timezone" text
);
--> statement-breakpoint
CREATE TABLE "workspace_overrides" (
	"workspace_id" uuid PRIMARY KEY,
	"credential_id" uuid,
	"default_model" text,
	"default_thinking_level" "settings_thinking_level",
	"default_approval_mode" "settings_approval_mode",
	"daily_spend_limit_cents" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_deliveries" (
	"id" uuid PRIMARY KEY,
	"trigger_id" uuid NOT NULL,
	"delivery_id" text NOT NULL,
	"body_digest" text,
	"status" "webhook_delivery_status" NOT NULL,
	"run_id" uuid,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "webhook_triggers" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bot_id" uuid NOT NULL,
	"provider" "webhook_provider" NOT NULL,
	"encrypted_secret" text NOT NULL,
	"secret_hint" text NOT NULL,
	"issue_project_id" uuid,
	"issue_settings" jsonb,
	"issue_api_token" text,
	"issue_revision" uuid,
	"event_filter" jsonb NOT NULL,
	"prompt_template" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issue_links" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"trigger_id" uuid NOT NULL,
	"provider" "issue_provider" NOT NULL,
	"external_id" text NOT NULL,
	"external_url" text NOT NULL,
	"external_status" text NOT NULL,
	"task_id" uuid NOT NULL,
	"sync_status" text DEFAULT 'active' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "issue_outbox" (
	"id" uuid PRIMARY KEY,
	"link_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"phase" text NOT NULL,
	"revision" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_access_tokens" (
	"id" uuid PRIMARY KEY,
	"token" text NOT NULL UNIQUE,
	"client_id" text NOT NULL,
	"session_id" uuid,
	"user_id" uuid,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"refresh_id" uuid,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"revoked" timestamp with time zone,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_clients" (
	"id" uuid PRIMARY KEY,
	"client_id" text NOT NULL UNIQUE,
	"client_secret" text,
	"client_discovery_id" text,
	"disabled" boolean,
	"skip_consent" boolean,
	"enable_end_session" boolean,
	"subject_type" text,
	"scopes" text[],
	"client_credentials_scopes" text[],
	"user_id" uuid,
	"created_at" timestamp with time zone,
	"updated_at" timestamp with time zone,
	"name" text,
	"uri" text,
	"icon" text,
	"contacts" text[],
	"tos" text,
	"policy" text,
	"software_id" text,
	"software_version" text,
	"software_statement" text,
	"redirect_uris" text[] NOT NULL,
	"post_logout_redirect_uris" text[],
	"backchannel_logout_uri" text,
	"backchannel_logout_session_required" boolean,
	"token_endpoint_auth_method" text,
	"application_type" text,
	"jwks" text,
	"jwks_uri" text,
	"grant_types" text[],
	"response_types" text[],
	"require_pkce" boolean,
	"dpop_bound_access_tokens" boolean,
	"reference_id" text,
	"metadata" jsonb
);
--> statement-breakpoint
CREATE TABLE "oauth_client_assertions" (
	"id" text PRIMARY KEY,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_client_resources" (
	"id" uuid PRIMARY KEY,
	"client_id" text NOT NULL,
	"resource_id" text NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "oauth_consents" (
	"id" uuid PRIMARY KEY,
	"client_id" text NOT NULL,
	"user_id" uuid,
	"reference_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"scopes" text[] NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_refresh_tokens" (
	"id" uuid PRIMARY KEY,
	"token" text NOT NULL UNIQUE,
	"client_id" text NOT NULL,
	"session_id" uuid,
	"user_id" uuid NOT NULL,
	"reference_id" text,
	"authorization_code_id" text,
	"resources" text[],
	"requested_user_info_claims" text[],
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone NOT NULL,
	"revoked" timestamp with time zone,
	"rotated_at" timestamp with time zone,
	"rotation_replay_response" text,
	"rotation_replay_expires_at" timestamp with time zone,
	"auth_time" timestamp with time zone,
	"confirmation" jsonb,
	"scopes" text[] NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_resources" (
	"id" uuid PRIMARY KEY,
	"identifier" text NOT NULL UNIQUE,
	"name" text NOT NULL,
	"access_token_ttl" integer,
	"refresh_token_ttl" integer,
	"signing_algorithm" text,
	"signing_key_id" text,
	"allowed_scopes" text[],
	"custom_claims" jsonb,
	"dpop_bound_access_tokens_required" boolean,
	"disabled" boolean,
	"created_at" timestamp with time zone,
	"updated_at" timestamp with time zone,
	"policy_version" integer,
	"metadata" jsonb
);
--> statement-breakpoint
CREATE TABLE "bot_template_skills" (
	"bot_id" uuid,
	"skill_id" uuid,
	CONSTRAINT "bot_template_skills_pkey" PRIMARY KEY("bot_id","skill_id")
);
--> statement-breakpoint
CREATE TABLE "notifications" (
	"id" uuid PRIMARY KEY,
	"user_id" uuid NOT NULL,
	"workspace_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"kind" "notification_kind" NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"target_path" text NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prompt_snippets" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"title" text NOT NULL,
	"template" text NOT NULL,
	"scope" "prompt_snippet_scope" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "workspace_export_grants" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"secret_hash" text NOT NULL,
	"confirmation_hash" text NOT NULL,
	"approved_by" uuid,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_configuration" (
	"enabled" boolean PRIMARY KEY,
	CONSTRAINT "billing_configuration_singleton" CHECK ("enabled")
);
--> statement-breakpoint
CREATE TABLE "billing_events" (
	"stripe_event_id" text PRIMARY KEY,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_plans" (
	"code" "billing_plan_code" PRIMARY KEY,
	"max_bots" integer NOT NULL,
	"max_concurrent_runs" integer NOT NULL,
	"monthly_microcents" bigint NOT NULL,
	"max_file_bytes" bigint NOT NULL,
	"sandbox_minutes" integer NOT NULL,
	"retention_days" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_buckets" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"kind" "credit_kind" NOT NULL,
	"source" text NOT NULL,
	"granted" bigint NOT NULL,
	"available" bigint NOT NULL,
	"refunded" bigint DEFAULT 0 NOT NULL,
	"refund_debt" bigint DEFAULT 0 NOT NULL,
	"purchase_amount" bigint,
	"currency" text,
	"starts_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "credit_buckets_source_key" UNIQUE("kind","source"),
	CONSTRAINT "credit_buckets_bounds" CHECK ("available" >= 0 and "refunded" >= 0 and "refund_debt" >= 0 and "available" + "refunded" <= "granted"),
	CONSTRAINT "credit_buckets_expiry" CHECK (("expires_at" is null) = ("kind" = 'top_up'))
);
--> statement-breakpoint
CREATE TABLE "credit_ledger" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"bucket_id" uuid NOT NULL,
	"reservation_id" uuid,
	"kind" text NOT NULL,
	"delta" bigint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "credit_reservations" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"amount" bigint NOT NULL,
	"allocations" jsonb NOT NULL,
	"charged" bigint,
	"expires_at" timestamp with time zone NOT NULL,
	"finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "model_pricing" (
	"provider" text,
	"model" text,
	"effective_from" timestamp with time zone,
	"input_cents_per_million" integer NOT NULL,
	"output_cents_per_million" integer NOT NULL,
	"cache_read_cents_per_million" integer NOT NULL,
	"cache_write_cents_per_million" integer NOT NULL,
	"reasoning_cents_per_million" integer NOT NULL,
	CONSTRAINT "model_pricing_pkey" PRIMARY KEY("provider","model","effective_from"),
	CONSTRAINT "model_pricing_nonnegative" CHECK (least("input_cents_per_million", "output_cents_per_million", "cache_read_cents_per_million", "cache_write_cents_per_million", "reasoning_cents_per_million") >= 0)
);
--> statement-breakpoint
CREATE TABLE "stripe_refunds" (
	"payment_id" text PRIMARY KEY,
	"currency" text NOT NULL,
	"amount" bigint NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY,
	"workspace_id" uuid NOT NULL UNIQUE,
	"plan_code" "billing_plan_code" NOT NULL,
	"stripe_customer_id" text NOT NULL UNIQUE,
	"stripe_subscription_id" text UNIQUE,
	"status" "billing_state" DEFAULT 'trialing'::"billing_state" NOT NULL,
	"current_period_start" timestamp with time zone,
	"current_period_end" timestamp with time zone,
	"grace_ends_at" timestamp with time zone,
	"last_event_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "frozen_sessions" (
	"token_hash" text PRIMARY KEY,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "model_operations" (
	"id" uuid PRIMARY KEY,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"duration_ms" integer NOT NULL,
	"outcome" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ops_audit_logs" (
	"id" uuid PRIMARY KEY,
	"actor_user_id" uuid NOT NULL,
	"actor_email" text NOT NULL,
	"action" text NOT NULL,
	"target_kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	"reason" text NOT NULL,
	"metadata" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "slo_alert_cooldowns" (
	"key" text PRIMARY KEY,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "prompt_links" (
	"ref_hash" text PRIMARY KEY,
	"workspace_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"created_by_user_id" uuid NOT NULL,
	"encrypted_text" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "approval_rules_target_idx" ON "approval_rules" ("workspace_id","target_kind","target_key","effect");--> statement-breakpoint
CREATE INDEX "approvals_bot_idx" ON "approvals" ("bot_id","id");--> statement-breakpoint
CREATE INDEX "approvals_run_idx" ON "approvals" ("run_id","id");--> statement-breakpoint
CREATE INDEX "approvals_workspace_pending_idx" ON "approvals" ("workspace_id","id") WHERE "status" = 'pending';--> statement-breakpoint
CREATE INDEX "approvals_expiry_idx" ON "approvals" ("expires_at","id") WHERE "status" = 'pending' and "expires_at" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "approvals_terminal_request_idx" ON "approvals" ("terminal_runner_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "approvals_request_idx" ON "approvals" ("run_id","request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "approvals_active_takeover_idx" ON "approvals" ("run_id") WHERE "kind" = 'human_takeover' and "status" = 'pending';--> statement-breakpoint
CREATE UNIQUE INDEX "project_path_rules_project_glob_idx" ON "project_path_rules" ("project_id","glob_pattern");--> statement-breakpoint
CREATE INDEX "accounts_user_id_idx" ON "accounts" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "accounts_provider_key" ON "accounts" ("provider_id","account_id");--> statement-breakpoint
CREATE INDEX "device_codes_user_id_idx" ON "device_codes" ("user_id");--> statement-breakpoint
CREATE INDEX "passkeys_user_idx" ON "passkeys" ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_user_id_idx" ON "sessions" ("user_id");--> statement-breakpoint
CREATE INDEX "two_factors_user_idx" ON "two_factors" ("user_id");--> statement-breakpoint
CREATE INDEX "verifications_identifier_idx" ON "verifications" ("identifier");--> statement-breakpoint
CREATE INDEX "bots_workspace_active_idx" ON "bots" ("workspace_id","name","id") WHERE "deleted_at" is null;--> statement-breakpoint
CREATE INDEX "bots_default_project_idx" ON "bots" ("default_project_id");--> statement-breakpoint
CREATE INDEX "messages_content_trgm_idx" ON "messages" USING gin ("content" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "messages_content_fts_idx" ON "messages" USING gin (to_tsvector('simple'::regconfig, coalesce("content", '')));--> statement-breakpoint
CREATE INDEX "messages_bot_idx" ON "messages" ("bot_id","id");--> statement-breakpoint
CREATE INDEX "messages_run_idx" ON "messages" ("run_id");--> statement-breakpoint
CREATE INDEX "messages_project_idx" ON "messages" ("project_id");--> statement-breakpoint
CREATE INDEX "messages_approval_idx" ON "messages" ("approval_id");--> statement-breakpoint
CREATE INDEX "routines_workspace_idx" ON "routines" ("workspace_id");--> statement-breakpoint
CREATE INDEX "routines_bot_idx" ON "routines" ("bot_id","id");--> statement-breakpoint
CREATE INDEX "routines_next_run_idx" ON "routines" ("next_run_at","id") WHERE "enabled" and "deleted_at" is null and "next_run_at" is not null;--> statement-breakpoint
CREATE INDEX "routines_ends_idx" ON "routines" ("ends_at","id") WHERE "enabled" and "deleted_at" is null and "next_run_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "channel_bindings_provider_chat_idx" ON "channel_bindings" ("provider","chat_id");--> statement-breakpoint
CREATE INDEX "channel_bindings_bot_idx" ON "channel_bindings" ("bot_id","workspace_id");--> statement-breakpoint
CREATE INDEX "channel_link_challenges_bot_expiry_idx" ON "channel_link_challenges" ("bot_id","expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "channel_outbox_binding_event_idx" ON "channel_outbox" ("binding_id","event_key");--> statement-breakpoint
CREATE INDEX "channel_outbox_pending_idx" ON "channel_outbox" ("created_at","id") WHERE "delivered_at" is null;--> statement-breakpoint
CREATE INDEX "cloud_turns_queue_idx" ON "cloud_turns" ("status","id");--> statement-breakpoint
CREATE INDEX "cloud_turns_bot_idx" ON "cloud_turns" ("bot_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "cloud_turns_running_bot_idx" ON "cloud_turns" ("bot_id") WHERE "status" = 'running';--> statement-breakpoint
CREATE INDEX "files_workspace_idx" ON "files" ("workspace_id","id");--> statement-breakpoint
CREATE INDEX "files_expiry_idx" ON "files" ("expires_at","id") WHERE "expires_at" is not null;--> statement-breakpoint
CREATE INDEX "bindings_project_idx" ON "runner_project_bindings" ("project_id");--> statement-breakpoint
CREATE INDEX "projects_workspace_idx" ON "projects" ("workspace_id");--> statement-breakpoint
CREATE INDEX "runners_workspace_idx" ON "runners" ("workspace_id");--> statement-breakpoint
CREATE INDEX "runners_registrant_idx" ON "runners" ("registered_by_user_id");--> statement-breakpoint
CREATE INDEX "tasks_title_trgm_idx" ON "tasks" USING gin ("title" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tasks_title_fts_idx" ON "tasks" USING gin (to_tsvector('simple'::regconfig, coalesce("title", '')));--> statement-breakpoint
CREATE INDEX "tasks_prompt_trgm_idx" ON "tasks" USING gin ("prompt" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "tasks_prompt_fts_idx" ON "tasks" USING gin (to_tsvector('simple'::regconfig, coalesce("prompt", '')));--> statement-breakpoint
CREATE INDEX "tasks_project_idx" ON "tasks" ("project_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_invitations_token_idx" ON "workspace_invitations" ("token_hash");--> statement-breakpoint
CREATE INDEX "workspace_invitations_expiry_idx" ON "workspace_invitations" ("expires_at");--> statement-breakpoint
CREATE INDEX "workspace_members_user_idx" ON "workspace_members" ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "workspaces_personal_owner_idx" ON "workspaces" ("owner_id") WHERE "is_personal" = true;--> statement-breakpoint
CREATE INDEX "workspaces_primary_owner_idx" ON "workspaces" ("owner_id");--> statement-breakpoint
CREATE INDEX "memories_content_trgm_idx" ON "memories" USING gin ("content" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "memories_content_fts_idx" ON "memories" USING gin (to_tsvector('simple'::regconfig, coalesce("content", '')));--> statement-breakpoint
CREATE INDEX "memories_workspace_scope_idx" ON "memories" ("workspace_id","scope","bot_id","id");--> statement-breakpoint
CREATE INDEX "memories_bot_idx" ON "memories" ("bot_id");--> statement-breakpoint
CREATE INDEX "memories_source_idx" ON "memories" ("source_message_id");--> statement-breakpoint
CREATE INDEX "memory_suggestions_pending_idx" ON "memory_suggestions" ("workspace_id","status","id");--> statement-breakpoint
CREATE INDEX "memory_suggestions_source_idx" ON "memory_suggestions" ("source_run_id");--> statement-breakpoint
CREATE INDEX "skill_workspaces_workspace_idx" ON "skill_workspaces" ("workspace_id","skill_id");--> statement-breakpoint
CREATE UNIQUE INDEX "skills_workspace_name_idx" ON "skills" ("workspace_id","name");--> statement-breakpoint
CREATE INDEX "skills_created_by_bot_idx" ON "skills" ("created_by_bot_id");--> statement-breakpoint
CREATE INDEX "push_tokens_user_idx" ON "push_tokens" ("user_id");--> statement-breakpoint
CREATE INDEX "artifacts_file_idx" ON "artifacts" ("file_id") WHERE "file_id" is not null;--> statement-breakpoint
CREATE INDEX "run_inputs_run_idx" ON "run_inputs" ("run_id","id");--> statement-breakpoint
CREATE INDEX "run_review_comments_run_idx" ON "run_review_comments" ("run_id");--> statement-breakpoint
CREATE INDEX "runs_summary_trgm_idx" ON "runs" USING gin ("summary" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "runs_summary_fts_idx" ON "runs" USING gin (to_tsvector('simple'::regconfig, coalesce("summary", '')));--> statement-breakpoint
CREATE INDEX "runs_task_idx" ON "runs" ("task_id","created_at");--> statement-breakpoint
CREATE INDEX "runs_bot_idx" ON "runs" ("bot_id","status");--> statement-breakpoint
CREATE INDEX "runs_message_idx" ON "runs" ("message_id");--> statement-breakpoint
CREATE INDEX "runs_parent_message_idx" ON "runs" ("parent_message_id");--> statement-breakpoint
CREATE INDEX "runs_routine_idx" ON "runs" ("routine_id");--> statement-breakpoint
CREATE INDEX "runs_sandbox_status_idx" ON "runs" ("sandbox_computer_id","status");--> statement-breakpoint
CREATE INDEX "runs_parent_idx" ON "runs" ("parent_run_id");--> statement-breakpoint
CREATE INDEX "runs_runner_status_idx" ON "runs" ("runner_id","status");--> statement-breakpoint
CREATE INDEX "runs_pending_restore_idx" ON "runs" ("runner_id","dispatch_deadline") WHERE "checkpoint_restore_status" = 'pending';--> statement-breakpoint
CREATE INDEX "runs_dispatch_deadline_idx" ON "runs" ("dispatch_deadline") WHERE "dispatch_deadline" is not null;--> statement-breakpoint
CREATE INDEX "runs_queue_idx" ON "runs" ("status","created_at");--> statement-breakpoint
CREATE INDEX "runs_preferred_queued_idx" ON "runs" ("preferred_runner_id","created_at") WHERE "status" = 'queued' and "preferred_runner_id" is not null;--> statement-breakpoint
CREATE INDEX "sandbox_billing_leases_expiry_idx" ON "sandbox_billing_leases" ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sandbox_team_workspace_idx" ON "sandbox_computers" ("workspace_id") WHERE "scope" = 'team';--> statement-breakpoint
CREATE UNIQUE INDEX "sandbox_private_bot_idx" ON "sandbox_computers" ("bot_id") WHERE "scope" = 'private';--> statement-breakpoint
CREATE INDEX "sandbox_workspace_idx" ON "sandbox_computers" ("workspace_id","id");--> statement-breakpoint
CREATE INDEX "sandbox_idle_idx" ON "sandbox_computers" ("last_active_at","id") WHERE "state" = 'running';--> statement-breakpoint
CREATE INDEX "sandbox_removals_due_idx" ON "sandbox_removals" ("provider","retry_at");--> statement-breakpoint
CREATE INDEX "bot_capabilities_server_idx" ON "bot_capabilities" ("server_id");--> statement-breakpoint
CREATE INDEX "connections_workspace_idx" ON "connections" ("workspace_id","id");--> statement-breakpoint
CREATE INDEX "mcp_invocations_server_idx" ON "mcp_invocations" ("server_id");--> statement-breakpoint
CREATE INDEX "mcp_server_workspaces_workspace_idx" ON "mcp_server_workspaces" ("workspace_id","server_id");--> statement-breakpoint
CREATE INDEX "mcp_servers_owner_idx" ON "mcp_servers" ("owner_id","id");--> statement-breakpoint
CREATE INDEX "provider_credentials_owner_idx" ON "provider_credentials" ("owner_id","id");--> statement-breakpoint
CREATE INDEX "usage_ledger_user_recent_idx" ON "usage_ledger" ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "usage_ledger_workspace_recent_idx" ON "usage_ledger" ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "usage_ledger_unsettled_idx" ON "usage_ledger" ("created_at","id") WHERE "settled_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_deliveries_idempotency_idx" ON "webhook_deliveries" ("trigger_id","delivery_id");--> statement-breakpoint
CREATE UNIQUE INDEX "webhook_deliveries_body_idx" ON "webhook_deliveries" ("trigger_id","body_digest");--> statement-breakpoint
CREATE INDEX "webhook_deliveries_latest_idx" ON "webhook_deliveries" ("trigger_id","received_at","id");--> statement-breakpoint
CREATE INDEX "webhook_triggers_bot_idx" ON "webhook_triggers" ("bot_id","id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_links_target_idx" ON "issue_links" ("project_id","provider","external_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_links_task_idx" ON "issue_links" ("task_id");--> statement-breakpoint
CREATE UNIQUE INDEX "issue_outbox_event_idx" ON "issue_outbox" ("link_id","run_id","phase");--> statement-breakpoint
CREATE INDEX "issue_outbox_pending_idx" ON "issue_outbox" ("status","updated_at");--> statement-breakpoint
CREATE INDEX "oauth_access_tokens_client_id_idx" ON "oauth_access_tokens" ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_access_tokens_session_id_idx" ON "oauth_access_tokens" ("session_id");--> statement-breakpoint
CREATE INDEX "oauth_access_tokens_user_id_idx" ON "oauth_access_tokens" ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_access_tokens_authorization_code_id_idx" ON "oauth_access_tokens" ("authorization_code_id");--> statement-breakpoint
CREATE INDEX "oauth_access_tokens_refresh_id_idx" ON "oauth_access_tokens" ("refresh_id");--> statement-breakpoint
CREATE INDEX "oauth_clients_user_id_idx" ON "oauth_clients" ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_client_resources_client_id_idx" ON "oauth_client_resources" ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_client_resources_resource_id_idx" ON "oauth_client_resources" ("resource_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_client_resources_pair_idx" ON "oauth_client_resources" ("client_id","resource_id");--> statement-breakpoint
CREATE INDEX "oauth_consents_client_id_idx" ON "oauth_consents" ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_consents_user_id_idx" ON "oauth_consents" ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_tokens_client_id_idx" ON "oauth_refresh_tokens" ("client_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_tokens_session_id_idx" ON "oauth_refresh_tokens" ("session_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_tokens_user_id_idx" ON "oauth_refresh_tokens" ("user_id");--> statement-breakpoint
CREATE INDEX "oauth_refresh_tokens_authorization_code_id_idx" ON "oauth_refresh_tokens" ("authorization_code_id");--> statement-breakpoint
CREATE INDEX "notifications_user_workspace_idx" ON "notifications" ("user_id","workspace_id","id");--> statement-breakpoint
CREATE INDEX "notifications_unread_idx" ON "notifications" ("user_id","workspace_id") WHERE "read_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "notifications_event_idx" ON "notifications" ("user_id","workspace_id","event_key");--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_snippets_personal_slug_idx" ON "prompt_snippets" ("workspace_id","user_id","slug") WHERE "scope" = 'personal';--> statement-breakpoint
CREATE UNIQUE INDEX "prompt_snippets_workspace_slug_idx" ON "prompt_snippets" ("workspace_id","slug") WHERE "scope" = 'workspace';--> statement-breakpoint
CREATE INDEX "workspace_export_grants_expiry_idx" ON "workspace_export_grants" ("expires_at");--> statement-breakpoint
CREATE INDEX "credit_buckets_workspace_idx" ON "credit_buckets" ("workspace_id","kind","expires_at");--> statement-breakpoint
CREATE INDEX "credit_ledger_workspace_idx" ON "credit_ledger" ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "credit_reservations_pending_idx" ON "credit_reservations" ("expires_at") WHERE "finished_at" is null;--> statement-breakpoint
CREATE INDEX "frozen_sessions_expiry_idx" ON "frozen_sessions" ("expires_at");--> statement-breakpoint
CREATE INDEX "model_operations_recent_idx" ON "model_operations" ("created_at");--> statement-breakpoint
CREATE INDEX "ops_audit_actor_idx" ON "ops_audit_logs" ("actor_user_id","created_at");--> statement-breakpoint
CREATE INDEX "ops_audit_target_idx" ON "ops_audit_logs" ("target_id","created_at");--> statement-breakpoint
CREATE INDEX "ops_audit_time_idx" ON "ops_audit_logs" ("created_at");--> statement-breakpoint
CREATE INDEX "prompt_links_workspace_idx" ON "prompt_links" ("workspace_id");--> statement-breakpoint
CREATE INDEX "prompt_links_project_idx" ON "prompt_links" ("project_id");--> statement-breakpoint
CREATE INDEX "prompt_links_creator_idx" ON "prompt_links" ("created_by_user_id");--> statement-breakpoint
CREATE INDEX "prompt_links_expiry_idx" ON "prompt_links" ("expires_at");--> statement-breakpoint
ALTER TABLE "approval_rules" ADD CONSTRAINT "approval_rules_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id");--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id");--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_terminal_runner_id_runners_id_fkey" FOREIGN KEY ("terminal_runner_id") REFERENCES "runners"("id");--> statement-breakpoint
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_decided_by_users_id_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "project_path_rules" ADD CONSTRAINT "project_path_rules_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "device_codes" ADD CONSTRAINT "device_codes_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "passkeys" ADD CONSTRAINT "passkeys_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "two_factors" ADD CONSTRAINT "two_factors_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_default_project_id_projects_id_fkey" FOREIGN KEY ("default_project_id") REFERENCES "projects"("id");--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_sandbox_computer_id_sandbox_computers_id_fkey" FOREIGN KEY ("sandbox_computer_id") REFERENCES "sandbox_computers"("id");--> statement-breakpoint
ALTER TABLE "bots" ADD CONSTRAINT "bots_preferred_runner_id_runners_id_fkey" FOREIGN KEY ("preferred_runner_id") REFERENCES "runners"("id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id");--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_approval_id_approvals_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approvals"("id");--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "routines" ADD CONSTRAINT "routines_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id");--> statement-breakpoint
ALTER TABLE "channel_bindings" ADD CONSTRAINT "channel_bindings_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "channel_bindings" ADD CONSTRAINT "channel_bindings_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "channel_bindings" ADD CONSTRAINT "channel_bindings_authorized_user_id_users_id_fkey" FOREIGN KEY ("authorized_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "channel_link_challenges" ADD CONSTRAINT "channel_link_challenges_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "channel_link_challenges" ADD CONSTRAINT "channel_link_challenges_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "channel_link_challenges" ADD CONSTRAINT "channel_link_challenges_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "channel_outbox" ADD CONSTRAINT "channel_outbox_binding_id_channel_bindings_id_fkey" FOREIGN KEY ("binding_id") REFERENCES "channel_bindings"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "channel_outbox" ADD CONSTRAINT "channel_outbox_approval_id_approvals_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approvals"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_id_messages_id_fkey" FOREIGN KEY ("id") REFERENCES "messages"("id");--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_reply_id_messages_id_fkey" FOREIGN KEY ("reply_id") REFERENCES "messages"("id");--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id");--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_routine_id_routines_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id");--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id");--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_approval_id_approvals_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approvals"("id");--> statement-breakpoint
ALTER TABLE "cloud_turns" ADD CONSTRAINT "cloud_turns_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id");--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_uploader_id_users_id_fkey" FOREIGN KEY ("uploader_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "files" ADD CONSTRAINT "files_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id");--> statement-breakpoint
ALTER TABLE "runner_project_bindings" ADD CONSTRAINT "runner_project_bindings_runner_id_runners_id_fkey" FOREIGN KEY ("runner_id") REFERENCES "runners"("id");--> statement-breakpoint
ALTER TABLE "runner_project_bindings" ADD CONSTRAINT "runner_project_bindings_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_reviewer_bot_id_bots_id_fkey" FOREIGN KEY ("reviewer_bot_id") REFERENCES "bots"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "runner_tokens" ADD CONSTRAINT "runner_tokens_runner_id_runners_id_fkey" FOREIGN KEY ("runner_id") REFERENCES "runners"("id");--> statement-breakpoint
ALTER TABLE "runners" ADD CONSTRAINT "runners_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "runners" ADD CONSTRAINT "runners_registered_by_user_id_users_id_fkey" FOREIGN KEY ("registered_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "tasks" ADD CONSTRAINT "tasks_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id");--> statement-breakpoint
ALTER TABLE "workspace_invitations" ADD CONSTRAINT "workspace_invitations_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_invitations" ADD CONSTRAINT "workspace_invitations_invited_by_users_id_fkey" FOREIGN KEY ("invited_by") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_members" ADD CONSTRAINT "workspace_members_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspaces" ADD CONSTRAINT "workspaces_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id");--> statement-breakpoint
ALTER TABLE "memories" ADD CONSTRAINT "memories_source_message_id_messages_id_fkey" FOREIGN KEY ("source_message_id") REFERENCES "messages"("id");--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "memory_suggestions" ADD CONSTRAINT "memory_suggestions_source_run_id_runs_id_fkey" FOREIGN KEY ("source_run_id") REFERENCES "runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill_workspaces" ADD CONSTRAINT "skill_workspaces_skill_id_skills_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skill_workspaces" ADD CONSTRAINT "skill_workspaces_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "skills" ADD CONSTRAINT "skills_created_by_bot_id_bots_id_fkey" FOREIGN KEY ("created_by_bot_id") REFERENCES "bots"("id");--> statement-breakpoint
ALTER TABLE "push_tokens" ADD CONSTRAINT "push_tokens_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id");--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_file_id_files_id_fkey" FOREIGN KEY ("file_id") REFERENCES "files"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id");--> statement-breakpoint
ALTER TABLE "run_inputs" ADD CONSTRAINT "run_inputs_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "run_inputs" ADD CONSTRAINT "run_inputs_author_user_id_users_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "run_review_comments" ADD CONSTRAINT "run_review_comments_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id");--> statement-breakpoint
ALTER TABLE "run_review_comments" ADD CONSTRAINT "run_review_comments_author_user_id_users_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_task_id_tasks_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_message_id_messages_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_parent_message_id_messages_id_fkey" FOREIGN KEY ("parent_message_id") REFERENCES "messages"("id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_routine_id_routines_id_fkey" FOREIGN KEY ("routine_id") REFERENCES "routines"("id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_sandbox_computer_id_sandbox_computers_id_fkey" FOREIGN KEY ("sandbox_computer_id") REFERENCES "sandbox_computers"("id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_parent_run_id_runs_id_fkey" FOREIGN KEY ("parent_run_id") REFERENCES "runs"("id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_runner_id_runners_id_fkey" FOREIGN KEY ("runner_id") REFERENCES "runners"("id");--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_preferred_runner_id_runners_id_fkey" FOREIGN KEY ("preferred_runner_id") REFERENCES "runners"("id");--> statement-breakpoint
ALTER TABLE "sandbox_billing_leases" ADD CONSTRAINT "sandbox_billing_leases_computer_id_sandbox_computers_id_fkey" FOREIGN KEY ("computer_id") REFERENCES "sandbox_computers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "sandbox_computers" ADD CONSTRAINT "sandbox_computers_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "sandbox_computers" ADD CONSTRAINT "sandbox_computers_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id");--> statement-breakpoint
ALTER TABLE "sandbox_computers" ADD CONSTRAINT "sandbox_computers_runner_id_runners_id_fkey" FOREIGN KEY ("runner_id") REFERENCES "runners"("id");--> statement-breakpoint
ALTER TABLE "bot_capabilities" ADD CONSTRAINT "bot_capabilities_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bot_capabilities" ADD CONSTRAINT "bot_capabilities_server_id_mcp_servers_id_fkey" FOREIGN KEY ("server_id") REFERENCES "mcp_servers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "connections" ADD CONSTRAINT "connections_server_id_mcp_servers_id_fkey" FOREIGN KEY ("server_id") REFERENCES "mcp_servers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_invocations" ADD CONSTRAINT "mcp_invocations_turn_id_cloud_turns_id_fkey" FOREIGN KEY ("turn_id") REFERENCES "cloud_turns"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_invocations" ADD CONSTRAINT "mcp_invocations_server_id_mcp_servers_id_fkey" FOREIGN KEY ("server_id") REFERENCES "mcp_servers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_invocations" ADD CONSTRAINT "mcp_invocations_approval_id_approvals_id_fkey" FOREIGN KEY ("approval_id") REFERENCES "approvals"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_server_workspaces" ADD CONSTRAINT "mcp_server_workspaces_server_id_mcp_servers_id_fkey" FOREIGN KEY ("server_id") REFERENCES "mcp_servers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_server_workspaces" ADD CONSTRAINT "mcp_server_workspaces_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "provider_credentials" ADD CONSTRAINT "provider_credentials_owner_id_users_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id");--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id");--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id");--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id");--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_credential_id_provider_credentials_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "provider_credentials"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "workspace_overrides" ADD CONSTRAINT "workspace_overrides_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_overrides" ADD CONSTRAINT "workspace_overrides_credential_id_provider_credentials_id_fkey" FOREIGN KEY ("credential_id") REFERENCES "provider_credentials"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_trigger_id_webhook_triggers_id_fkey" FOREIGN KEY ("trigger_id") REFERENCES "webhook_triggers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "webhook_deliveries" ADD CONSTRAINT "webhook_deliveries_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "webhook_triggers" ADD CONSTRAINT "webhook_triggers_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "webhook_triggers" ADD CONSTRAINT "webhook_triggers_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "webhook_triggers" ADD CONSTRAINT "webhook_triggers_issue_project_id_projects_id_fkey" FOREIGN KEY ("issue_project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_trigger_id_webhook_triggers_id_fkey" FOREIGN KEY ("trigger_id") REFERENCES "webhook_triggers"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_links" ADD CONSTRAINT "issue_links_task_id_tasks_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_outbox" ADD CONSTRAINT "issue_outbox_link_id_issue_links_id_fkey" FOREIGN KEY ("link_id") REFERENCES "issue_links"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "issue_outbox" ADD CONSTRAINT "issue_outbox_run_id_runs_id_fkey" FOREIGN KEY ("run_id") REFERENCES "runs"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_access_tokens" ADD CONSTRAINT "oauth_access_tokens_client_id_oauth_clients_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_clients"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_access_tokens" ADD CONSTRAINT "oauth_access_tokens_session_id_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "oauth_access_tokens" ADD CONSTRAINT "oauth_access_tokens_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_access_tokens" ADD CONSTRAINT "oauth_access_tokens_refresh_id_oauth_refresh_tokens_id_fkey" FOREIGN KEY ("refresh_id") REFERENCES "oauth_refresh_tokens"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_clients" ADD CONSTRAINT "oauth_clients_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_client_resources" ADD CONSTRAINT "oauth_client_resources_client_id_oauth_clients_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_clients"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_client_resources" ADD CONSTRAINT "oauth_client_resources_CxFm94nYigrM_fkey" FOREIGN KEY ("resource_id") REFERENCES "oauth_resources"("identifier") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_consents" ADD CONSTRAINT "oauth_consents_client_id_oauth_clients_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_clients"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_consents" ADD CONSTRAINT "oauth_consents_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_refresh_tokens" ADD CONSTRAINT "oauth_refresh_tokens_client_id_oauth_clients_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "oauth_clients"("client_id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "oauth_refresh_tokens" ADD CONSTRAINT "oauth_refresh_tokens_session_id_sessions_id_fkey" FOREIGN KEY ("session_id") REFERENCES "sessions"("id") ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE "oauth_refresh_tokens" ADD CONSTRAINT "oauth_refresh_tokens_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bot_template_skills" ADD CONSTRAINT "bot_template_skills_bot_id_bots_id_fkey" FOREIGN KEY ("bot_id") REFERENCES "bots"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "bot_template_skills" ADD CONSTRAINT "bot_template_skills_skill_id_skills_id_fkey" FOREIGN KEY ("skill_id") REFERENCES "skills"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "prompt_snippets" ADD CONSTRAINT "prompt_snippets_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "prompt_snippets" ADD CONSTRAINT "prompt_snippets_user_id_users_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_export_grants" ADD CONSTRAINT "workspace_export_grants_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "workspace_export_grants" ADD CONSTRAINT "workspace_export_grants_approved_by_users_id_fkey" FOREIGN KEY ("approved_by") REFERENCES "users"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "credit_buckets" ADD CONSTRAINT "credit_buckets_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_bucket_id_credit_buckets_id_fkey" FOREIGN KEY ("bucket_id") REFERENCES "credit_buckets"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "credit_ledger" ADD CONSTRAINT "credit_ledger_reservation_id_credit_reservations_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "credit_reservations"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "credit_reservations" ADD CONSTRAINT "credit_reservations_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_code_billing_plans_code_fkey" FOREIGN KEY ("plan_code") REFERENCES "billing_plans"("code");--> statement-breakpoint
ALTER TABLE "prompt_links" ADD CONSTRAINT "prompt_links_workspace_id_workspaces_id_fkey" FOREIGN KEY ("workspace_id") REFERENCES "workspaces"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "prompt_links" ADD CONSTRAINT "prompt_links_project_id_projects_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE;--> statement-breakpoint
ALTER TABLE "prompt_links" ADD CONSTRAINT "prompt_links_created_by_user_id_users_id_fkey" FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE CASCADE;
--> statement-breakpoint
CREATE FUNCTION "public"."reject_ops_audit_mutation"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'operations audit records are append-only' USING ERRCODE = '55000';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER "ops_audit_rows_append_only"
BEFORE UPDATE OR DELETE ON "public"."ops_audit_logs"
FOR EACH ROW EXECUTE FUNCTION "public"."reject_ops_audit_mutation"();
--> statement-breakpoint
CREATE TRIGGER "ops_audit_table_append_only"
BEFORE TRUNCATE ON "public"."ops_audit_logs"
FOR EACH STATEMENT EXECUTE FUNCTION "public"."reject_ops_audit_mutation"();
