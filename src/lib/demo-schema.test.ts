import { expect, test } from "bun:test";
import fs from "node:fs";
import { DemoSchema, demoJsonSchema, SCHEMA_URL } from "./demo-schema";

const root = new URL("../../", import.meta.url);
const read = (file: string) => fs.readFileSync(new URL(file, root), "utf8");

test("schema/demo.schema.json matches DemoSchema (bun run schema regenerates it)", () => {
  expect(read("schema/demo.schema.json")).toBe(demoJsonSchema());
});

test("the template and the bundled demos name the schema and follow it", () => {
  for (const file of ["templates/blank/demo.json", "demos/nginx/demo.json", "demos/prometheus/demo.json", "demos/slurm/demo.json"]) {
    const config = JSON.parse(read(file));
    expect(config.$schema).toBe(SCHEMA_URL);
    expect(DemoSchema.safeParse(config).success).toBe(true);
  }
});
