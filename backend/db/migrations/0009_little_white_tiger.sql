CREATE TABLE `document_revision` (
	`id` text PRIMARY KEY NOT NULL,
	`tutorial_id` text NOT NULL,
	`kind` text NOT NULL,
	`page_id` text,
	`rev` integer NOT NULL,
	`content` text NOT NULL,
	`saved_by` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`tutorial_id`) REFERENCES `tutorial`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`page_id`) REFERENCES `tutorial_page`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`saved_by`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_document_revision_doc` ON `document_revision` (`tutorial_id`,`kind`,`page_id`,`created_at`);