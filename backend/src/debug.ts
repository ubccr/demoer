import pino, { type TransportSingleOptions } from "pino";
import type { PrettyOptions } from "pino-pretty";

const transport: TransportSingleOptions<PrettyOptions> | undefined = process
  .stdout.isTTY
  ? {
      target: "pino-pretty",
      options: { colorize: true, singleLine: true },
    }
  : undefined;

export const logger = pino({
  level: process.env.LOG_LEVEL || "info",
  transport,
  serializers: {
    ...pino.stdSerializers,
    data: (value: unknown) => {
      if (value instanceof Map) return Object.fromEntries(value);
      return value;
    },
  },
});

export const sessionLog = logger.child({ context: "session" });
export const wsLog = logger.child({ context: "ws" });
export const classLog = logger.child({ context: "class" });
export const dockerLog = logger.child({ context: "docker" });
export const tutorialsLog = logger.child({ context: "tutorials" });
export const proxyLog = logger.child({ context: "proxy" });
