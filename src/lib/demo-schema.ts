import { z } from "zod";

export const SCHEMA_URL = "https://raw.githubusercontent.com/ubccr/demoer/main/schema/demo.schema.json";

export const TerminalSchema = z
  .strictObject({
    title: z.string().min(1).describe("The tab's name."),
    command: z.array(z.string()).min(1).optional().describe("The program and its arguments, run as the demo user. Without it the tab runs a login shell."),
    readOnly: z.boolean().optional().describe("Shows the program's output but takes no typing, such as a log being followed."),
  })
  .describe("A terminal tab.");

export const AppSchema = z
  .strictObject({
    title: z.string().min(1).describe("The tab's name."),
    port: z.int().min(1).max(65535).describe("The port the app listens on inside the machine."),
    path: z.string().regex(/^\//, { error: 'Must start with "/"' }).describe("The page the tab opens first, such as /."),
  })
  .describe("A web app in the machine, shown in a tab of its own.");

export const DemoSchema = z
  .strictObject({
    $schema: z.string().optional().describe("This file's JSON Schema, for editors."),
    title: z.string().min(1).describe("The demo's name, shown in the page header and the browser tab."),
    description: z.string().min(1).optional().describe("One line about the demo, shown under its title on the index page that demoer build --all writes."),
    memoryMiB: z.int().positive().describe("The machine's memory, in MiB."),
    terminals: z.array(TerminalSchema).describe("The terminal tabs, in order."),
    app: AppSchema.optional(),
  })
  .describe("A Demoer demo: see https://github.com/ubccr/demoer#writing-a-demo");

/** The JSON Schema of demo.json, as committed in schema/demo.schema.json. */
export const demoJsonSchema = () => `${JSON.stringify(z.toJSONSchema(DemoSchema, { target: "draft-2020-12" }), null, 2)}\n`;

export type TerminalConfig = z.infer<typeof TerminalSchema>;
export type AppConfig = z.infer<typeof AppSchema>;
export type DemoConfig = z.infer<typeof DemoSchema>;

/** What demoer build and demoer serve put in the page, in the script element with id demoer-content. */
export interface DemoContent {
  /** The demo's folder name, which also names its disk image and its storage in the browser. */
  name: string;
  config: DemoConfig;
  pages: { title: string; markdown: string }[];
  /** Whether an index page is served at the demo's host without its leading `<name>.`. */
  index?: boolean;
}
