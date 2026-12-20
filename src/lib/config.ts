import demo from "@demo/demo.json";
import type { DemoConfig } from "./demo-schema";

export type { AppConfig, DemoConfig, TerminalConfig } from "./demo-schema";

export const config: DemoConfig = demo;
