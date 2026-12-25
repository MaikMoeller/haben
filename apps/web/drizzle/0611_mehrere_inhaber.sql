ALTER TABLE "invitations" DROP CONSTRAINT "invitations_role";--> statement-breakpoint
DROP INDEX "user_inhaber_single";--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_role" CHECK ("invitations"."role" in ('inhaber', 'steuerberatung', 'vertrieb'));