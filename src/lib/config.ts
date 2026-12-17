import demo from "../../demo/demo.json";

export interface TerminalConfig {
  title: string;
  command?: string[];
  readOnly?: boolean;
}

export interface AppConfig {
  title: string;
  port: number;
  path: string;
}

export interface DemoConfig {
  title: string;
  memoryMiB: number;
  terminals: TerminalConfig[];
  app?: AppConfig;
}

export const config: DemoConfig = demo;
