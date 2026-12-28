CREATE TABLE "device_code" (
	"id" text PRIMARY KEY,
	"device_code" text NOT NULL,
	"user_code" text NOT NULL,
	"user_id" text,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"last_polled_at" timestamp with time zone,
	"polling_interval" integer,
	"client_id" text NOT NULL,
	"scope" text
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_device_code_device" ON "device_code" ("device_code");--> statement-breakpoint
CREATE UNIQUE INDEX "idx_device_code_user_code" ON "device_code" ("user_code");--> statement-breakpoint
CREATE INDEX "idx_device_code_expires" ON "device_code" ("expires_at");--> statement-breakpoint
ALTER TABLE "device_code" ADD CONSTRAINT "device_code_user_id_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE;