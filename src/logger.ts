import { createLogger, format, transports } from "winston";

export const logger = createLogger({
    level: "info",
    defaultMeta: { service: "config" },
    format: format.combine(format.timestamp(), format.json()),
    transports: [new transports.Console()],
});
