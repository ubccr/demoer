import { z } from "zod"

/** The tutorial settings, as the API accepts them and as the importer accepts a config.yml. */
export const configFields = {
  title: z.string().trim().min(1, "must be 1–200 characters").max(200, "must be 1–200 characters"),
  description: z.string().max(2000, "must be at most 2000 characters").default(""),
  difficulty: z.enum(["", "beginner", "intermediate", "advanced"]).default(""),
  tags: z
    .array(z.string().trim().max(32).regex(/^[a-z0-9][a-z0-9 _-]*$/i, "letters, digits, spaces, hyphens and underscores only"))
    .max(12, "at most 12 tags")
    .default([])
    .transform((tags) => [...new Set(tags)]),
  // Not checked against the compose services: the compose file may be mid-edit, and a launch falls back to the first service with a terminal.
  primary: z.string().default(""),
}
