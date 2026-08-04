CREATE TABLE `tutorial` (
	`id` text PRIMARY KEY NOT NULL,
	`slug` text NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`difficulty` text DEFAULT '' NOT NULL,
	`tags` text DEFAULT '[]' NOT NULL,
	`primary_service` text DEFAULT '' NOT NULL,
	`compose_text` text DEFAULT '' NOT NULL,
	`compose_mirror_hash` text,
	`compose_mirrored_at` integer,
	`compose_mirror_error` text,
	`status` text DEFAULT 'draft' NOT NULL,
	`author_id` text,
	`updated_by` text,
	`config_rev` integer DEFAULT 1 NOT NULL,
	`compose_rev` integer DEFAULT 1 NOT NULL,
	`pages_rev` integer DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`author_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`updated_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tutorial_slug_unique` ON `tutorial` (`slug`);--> statement-breakpoint
CREATE TABLE `tutorial_asset` (
	`id` text PRIMARY KEY NOT NULL,
	`tutorial_id` text NOT NULL,
	`name` text NOT NULL,
	`content_type` text NOT NULL,
	`size` integer NOT NULL,
	`sha256` text NOT NULL,
	`data` blob NOT NULL,
	`uploaded_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tutorial_id`) REFERENCES `tutorial`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`uploaded_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uniq_tutorial_asset_name` ON `tutorial_asset` (`tutorial_id`,`name`);--> statement-breakpoint
CREATE TABLE `tutorial_page` (
	`id` text PRIMARY KEY NOT NULL,
	`tutorial_id` text NOT NULL,
	`position` integer NOT NULL,
	`title` text DEFAULT '' NOT NULL,
	`content` text DEFAULT '' NOT NULL,
	`rev` integer DEFAULT 1 NOT NULL,
	`updated_by` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`tutorial_id`) REFERENCES `tutorial`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`updated_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_tutorial_page_order` ON `tutorial_page` (`tutorial_id`,`position`);