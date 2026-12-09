ALTER TYPE "public"."llm_operation" ADD VALUE 'categorize';--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD COLUMN "category" text;--> statement-breakpoint
ALTER TABLE "bank_transactions" ADD COLUMN "counterparty" text;