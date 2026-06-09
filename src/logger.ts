import { createLogger, format, transports } from 'winston';

const winstonLogger = createLogger({
    level: 'info',
    format: format.combine(
        format.colorize(),
        format.printf(({ level, message }) => `${level}: ${String(message)}`)
    ),
    transports: [new transports.Console()],
});

function formatError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export const logger = {
    info: (message: string): void => {
        winstonLogger.info(message);
    },
    warn: (message: string): void => {
        winstonLogger.warn(message);
    },
    error: (error: unknown): void => {
        winstonLogger.error(formatError(error));
    },
};
