const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');
const path = require('path');
const crypto = require('crypto');

const LOG_DIR = process.env.LOG_DIR || './logs';
const LOG_LEVEL = process.env.LOG_LEVEL || 'info';
const LOG_RETENTION_DAYS = process.env.LOG_RETENTION_DAYS || '90';

/**
 * Hash phone numbers for GDPR compliance in logs
 */
function hashPhoneNumber(phone) {
  if (!phone) return 'unknown';
  return crypto.createHash('sha256').update(phone).digest('hex').substring(0, 12);
}

/**
 * Custom format that hashes phone numbers in log output
 */
const privacyFormat = winston.format((info) => {
  if (info.recipient) {
    info.recipient_hash = hashPhoneNumber(info.recipient);
    delete info.recipient;
  }
  if (info.sender) {
    info.sender_hash = hashPhoneNumber(info.sender);
    delete info.sender;
  }
  if (info.to) {
    info.to_hash = hashPhoneNumber(info.to);
    delete info.to;
  }
  if (info.from) {
    info.from_hash = hashPhoneNumber(info.from);
    delete info.from;
  }
  return info;
});

const logger = winston.createLogger({
  level: LOG_LEVEL,
  format: winston.format.combine(
    winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
    privacyFormat(),
    winston.format.errors({ stack: true }),
    winston.format.json()
  ),
  defaultMeta: { service: 'whatsapp-gateway' },
  transports: [
    // Console transport (always enabled)
    new winston.transports.Console({
      format: winston.format.combine(
        winston.format.colorize(),
        winston.format.printf(({ timestamp, level, message, service, ...meta }) => {
          const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
          return `${timestamp} [${service}] ${level}: ${message}${metaStr}`;
        })
      ),
    }),
    // Rotating file transport - all logs
    new DailyRotateFile({
      dirname: LOG_DIR,
      filename: 'gateway-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      maxFiles: `${LOG_RETENTION_DAYS}d`,
      maxSize: '20m',
      zippedArchive: true,
    }),
    // Rotating file transport - errors only
    new DailyRotateFile({
      dirname: LOG_DIR,
      filename: 'gateway-error-%DATE%.log',
      datePattern: 'YYYY-MM-DD',
      level: 'error',
      maxFiles: `${LOG_RETENTION_DAYS}d`,
      maxSize: '20m',
      zippedArchive: true,
    }),
  ],
});

module.exports = { logger, hashPhoneNumber };
