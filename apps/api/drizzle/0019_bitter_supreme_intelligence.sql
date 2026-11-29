CREATE TABLE "account_file_deletions" (
	"storage_key" text PRIMARY KEY NOT NULL,
	"retry_at" timestamp with time zone DEFAULT now() NOT NULL
);
