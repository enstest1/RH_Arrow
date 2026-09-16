/**
 * logger.js — Winston module used by the NFT minter and detect path.
 *
 * Console for the live terminal; files under logs/ so local test runs
 * leave reviewable data after the UI is refreshed or restarted.
 * Never pass secrets (PRIVATE_KEY, RPC tokens) into meta.
 */
import fs from 'node:fs';
import path from 'node:path';
import winston from 'winston';

const LOG_DIR = process.env.LOG_DIR || path.resolve(process.cwd(), 'logs');
try { fs.mkdirSync(LOG_DIR, { recursive: true }); } catch { /* first write still fails loudly */ }

const jsonLine = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  winston.format.json(),
);

/** @type {winston.Logger} */
export const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || 'info',
  defaultMeta: { app: 'rh-minter' },
  transports: [
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'mint.jsonl'),
      format: jsonLine,
      maxsize: 5 * 1024 * 1024,
      maxFiles: 5,
    }),
    new winston.transports.File({
      filename: path.join(LOG_DIR, 'mint.log'),
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.printf((i) => {
          const extra = i.event || i.step ? ` [${i.event || i.step}]` : '';
          return `${i.timestamp} ${i.level}:${extra} ${i.message}`;
        }),
      ),
      maxsize: 5 * 1024 * 1024,
      maxFiles: 3,
    }),
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf((i) => `[${i.level}] ${i.message}`),
      ),
    }),
  ],
});

export function logDir() {
  return LOG_DIR;
}
