ALTER TABLE "limits" ADD COLUMN "cleanup_interval" varchar DEFAULT '1h' NOT NULL;--> statement-breakpoint
ALTER TABLE "limits" ADD COLUMN "managed_by_default_user_limit" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "default_user_limit_value" integer;--> statement-breakpoint
ALTER TABLE "organization" ADD COLUMN "default_user_limit_cleanup_interval" varchar DEFAULT '1h';--> statement-breakpoint
UPDATE "limits"
SET "cleanup_interval" = COALESCE("organization"."limit_cleanup_interval", '1h')
FROM "organization"
WHERE (
	("limits"."entity_type" = 'organization' AND "limits"."entity_id" = "organization"."id")
	OR (
		"limits"."entity_type" = 'team'
		AND EXISTS (
			SELECT 1 FROM "team"
			WHERE "team"."id" = "limits"."entity_id"
				AND "team"."organization_id" = "organization"."id"
		)
	)
	OR (
		"limits"."entity_type" = 'agent'
		AND EXISTS (
			SELECT 1 FROM "agents"
			WHERE "agents"."id"::text = "limits"."entity_id"
				AND "agents"."organization_id" = "organization"."id"
		)
	)
	OR (
		"limits"."entity_type" = 'user'
		AND EXISTS (
			SELECT 1 FROM "member"
			WHERE "member"."user_id" = "limits"."entity_id"
				AND "member"."organization_id" = "organization"."id"
		)
	)
	OR (
		"limits"."entity_type" = 'virtual_key'
		AND EXISTS (
			SELECT 1 FROM "virtual_api_keys"
			WHERE "virtual_api_keys"."id"::text = "limits"."entity_id"
				AND "virtual_api_keys"."organization_id" = "organization"."id"
		)
	)
);
