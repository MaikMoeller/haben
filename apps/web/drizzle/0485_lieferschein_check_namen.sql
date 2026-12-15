ALTER TABLE "delivery_note_drafts" DROP CONSTRAINT "delivery_note_drafts_recipient_frei";--> statement-breakpoint
ALTER TABLE "delivery_note_drafts" DROP CONSTRAINT "delivery_note_drafts_recipient_einer";--> statement-breakpoint
ALTER TABLE "delivery_note_drafts" DROP CONSTRAINT "delivery_note_drafts_ein_bezug";--> statement-breakpoint
ALTER TABLE "delivery_notes" DROP CONSTRAINT "delivery_notes_ein_bezug";--> statement-breakpoint
ALTER TABLE "delivery_note_drafts" ADD CONSTRAINT "delivery_note_drafts_free_recipient" CHECK ("delivery_note_drafts"."order_confirmation_id" is null or ("delivery_note_drafts"."contact_id" is null and "delivery_note_drafts"."recipient" is null));--> statement-breakpoint
ALTER TABLE "delivery_note_drafts" ADD CONSTRAINT "delivery_note_drafts_one_recipient" CHECK ("delivery_note_drafts"."contact_id" is null or "delivery_note_drafts"."recipient" is null);--> statement-breakpoint
ALTER TABLE "delivery_note_drafts" ADD CONSTRAINT "delivery_note_drafts_one_reference" CHECK ("delivery_note_drafts"."order_confirmation_id" is null or "delivery_note_drafts"."invoice_id" is null);--> statement-breakpoint
ALTER TABLE "delivery_notes" ADD CONSTRAINT "delivery_notes_one_reference" CHECK ("delivery_notes"."order_confirmation_id" is null or "delivery_notes"."invoice_id" is null);