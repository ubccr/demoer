import { z } from "zod";

export const TerminalSchema = z.strictObject({
  title: z.string().min(1),
  command: z.array(z.string()).min(1).optional(),
  readOnly: z.boolean().optional(),
});

export const AppSchema = z.strictObject({
  title: z.string().min(1),
  port: z.int().min(1).max(65535),
  path: z.string().startsWith("/"),
});

export const DemoSchema = z.strictObject({
  title: z.string().min(1),
  memoryMiB: z.int().positive(),
  terminals: z.array(TerminalSchema),
  app: AppSchema.optional(),
});

export type TerminalConfig = z.infer<typeof TerminalSchema>;
export type AppConfig = z.infer<typeof AppSchema>;
export type DemoConfig = z.infer<typeof DemoSchema>;

/** What demoer build and demoer serve put in the page, in the script element with id demoer-content. */
export interface DemoContent {
  /** The demo's folder name, which also names its disk image and its storage in the browser. */
  name: string;
  config: DemoConfig;
  pages: { title: string; markdown: string }[];
}
