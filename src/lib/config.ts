import { initialContent } from "./content";

export type { AppConfig, TerminalConfig } from "./demo-schema";

export const config = initialContent.config;
export const demoName = initialContent.name;

const prefix = `${demoName}.`;
/** The page listing every demo. Undefined at a host that does not start with the demo's name, such as demoer preview's localhost, which has no index page. */
export const indexUrl = initialContent.index && location.host.startsWith(prefix) ? `${location.protocol}//${location.host.slice(prefix.length)}/` : undefined;
