import { createLogger, format, transports } from "winston";

export const logger = createLogger({
    level: "info",
    format: format.combine(
        format.colorize(),
        format.printf(({ level, message }) => `${level}: ${message}`),
    ),
    transports: [new transports.Console()],
});
