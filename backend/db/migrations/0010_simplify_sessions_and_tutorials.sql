ALTER TABLE `live_session` DROP COLUMN `compose_path`;--> statement-breakpoint
ALTER TABLE `live_session` DROP COLUMN `shells`;--> statement-breakpoint
ALTER TABLE `live_session` DROP COLUMN `users`;--> statement-breakpoint
ALTER TABLE `live_session` DROP COLUMN `workdirs`;--> statement-breakpoint
ALTER TABLE `tutorial` DROP COLUMN `compose_mirror_hash`;--> statement-breakpoint
ALTER TABLE `tutorial` DROP COLUMN `compose_mirrored_at`;--> statement-breakpoint
ALTER TABLE `tutorial` DROP COLUMN `compose_mirror_error`;--> statement-breakpoint
ALTER TABLE `user` DROP COLUMN `disabled`;