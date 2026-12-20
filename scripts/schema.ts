import { demoJsonSchema } from "../src/lib/demo-schema";

await Bun.write(new URL("../schema/demo.schema.json", import.meta.url), demoJsonSchema());
