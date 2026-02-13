const { logger } = require('../utils/logger');

/**
 * Token Bucket Rate Limiter
 * Supports hourly and daily limits with configurable parameters.
 * Uses in-memory storage (Redis support can be added later).
 */
class RateLimiter {
  constructor(options = {}) {
    this.hourlyLimit = parseInt(process.env.RATE_LIMIT_HOURLY) || options.hourlyLimit || 120;
    this.dailyLimit = parseInt(process.env.RATE_LIMIT_DAILY) || options.dailyLimit || 500;
    this.minDelayMs = parseInt(process.env.MIN_MESSAGE_DELAY_MS) || options.minDelayMs || 2000;
    this.delayVarianceMs = parseInt(process.env.MESSAGE_DELAY_VARIANCE_MS) || options.delayVarianceMs || 500;

    // In-memory counters per number
    this.hourlyCounters = new Map();
    this.dailyCounters = new Map();
    this.lastMessageTime = new Map();

    // Cleanup interval - reset counters periodically
    this._startCleanupInterval();

    logger.info('Rate limiter initialized', {
      hourlyLimit: this.hourlyLimit,
      dailyLimit: this.dailyLimit,
      minDelayMs: this.minDelayMs,
    });
  }

  /**
   * Check if a message can be sent to the given number
   * @param {string} number - The recipient phone number
   * @returns {{ allowed: boolean, reason?: string, retryAfterMs?: number, remaining: { hourly: number, daily: number } }}
   */
  check(number) {
    const now = Date.now();
    const hourKey = this._getHourKey(number);
    const dayKey = this._getDayKey(number);

    const hourlyCount = this.hourlyCounters.get(hourKey) || 0;
    const dailyCount = this.dailyCounters.get(dayKey) || 0;

    const remaining = {
      hourly: Math.max(0, this.hourlyLimit - hourlyCount),
      daily: Math.max(0, this.dailyLimit - dailyCount),
    };

    // Check daily limit
    if (dailyCount >= this.dailyLimit) {
      logger.warn('Daily rate limit reached', { number, dailyCount, dailyLimit: this.dailyLimit });
      return {
        allowed: false,
        reason: 'daily_limit_exceeded',
        message: `Daily limit of ${this.dailyLimit} messages reached`,
        retryAfterMs: this._msUntilNextDay(),
        remaining,
      };
    }

    // Check hourly limit
    if (hourlyCount >= this.hourlyLimit) {
      logger.warn('Hourly rate limit reached', { number, hourlyCount, hourlyLimit: this.hourlyLimit });
      return {
        allowed: false,
        reason: 'hourly_limit_exceeded',
        message: `Hourly limit of ${this.hourlyLimit} messages reached`,
        retryAfterMs: this._msUntilNextHour(),
        remaining,
      };
    }

    // Check minimum delay between messages
    const lastTime = this.lastMessageTime.get(number) || 0;
    const elapsed = now - lastTime;
    if (elapsed < this.minDelayMs) {
      const waitMs = this.minDelayMs - elapsed;
      return {
        allowed: false,
        reason: 'min_delay_not_met',
        message: `Minimum delay between messages not met. Wait ${waitMs}ms`,
        retryAfterMs: waitMs,
        remaining,
      };
    }

    return { allowed: true, remaining };
  }

  /**
   * Record that a message was sent
   * @param {string} number - The recipient phone number
   */
  record(number) {
    const hourKey = this._getHourKey(number);
    const dayKey = this._getDayKey(number);

    this.hourlyCounters.set(hourKey, (this.hourlyCounters.get(hourKey) || 0) + 1);
    this.dailyCounters.set(dayKey, (this.dailyCounters.get(dayKey) || 0) + 1);
    this.lastMessageTime.set(number, Date.now());
  }

  /**
   * Get the delay to use before sending the next message (human-like variance)
   * @returns {number} Delay in milliseconds
   */
  getDelay() {
    const variance = Math.floor(Math.random() * this.delayVarianceMs * 2) - this.delayVarianceMs;
    return Math.max(500, this.minDelayMs + variance);
  }

  /**
   * Get current status for health/monitoring
   * @returns {{ hourly_sent: number, daily_sent: number, hourly_remaining: number, daily_remaining: number }}
   */
  getStatus() {
    let totalHourly = 0;
    let totalDaily = 0;
    const now = new Date();
    const hourPrefix = `${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}-${now.getUTCHours()}`;
    const dayPrefix = `${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}`;

    for (const [key, count] of this.hourlyCounters) {
      if (key.includes(hourPrefix)) totalHourly += count;
    }
    for (const [key, count] of this.dailyCounters) {
      if (key.includes(dayPrefix)) totalDaily += count;
    }

    return {
      hourly_sent: totalHourly,
      daily_sent: totalDaily,
      hourly_remaining: Math.max(0, this.hourlyLimit - totalHourly),
      daily_remaining: Math.max(0, this.dailyLimit - totalDaily),
      hourly_limit: this.hourlyLimit,
      daily_limit: this.dailyLimit,
    };
  }

  // --- Private helpers ---

  _getHourKey(number) {
    const now = new Date();
    return `${number}:${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}-${now.getUTCHours()}`;
  }

  _getDayKey(number) {
    const now = new Date();
    return `${number}:${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}`;
  }

  _msUntilNextHour() {
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(next.getUTCHours() + 1, 0, 0, 0);
    return next.getTime() - now.getTime();
  }

  _msUntilNextDay() {
    const now = new Date();
    const next = new Date(now);
    next.setUTCDate(next.getUTCDate() + 1);
    next.setUTCHours(0, 0, 0, 0);
    return next.getTime() - now.getTime();
  }

  _startCleanupInterval() {
    // Clean up old keys every hour
    setInterval(() => {
      const now = new Date();
      const currentHourPrefix = `${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}-${now.getUTCHours()}`;
      const currentDayPrefix = `${now.getUTCFullYear()}-${now.getUTCMonth()}-${now.getUTCDate()}`;

      for (const key of this.hourlyCounters.keys()) {
        if (!key.includes(currentHourPrefix)) {
          this.hourlyCounters.delete(key);
        }
      }
      for (const key of this.dailyCounters.keys()) {
        if (!key.includes(currentDayPrefix)) {
          this.dailyCounters.delete(key);
        }
      }

      logger.debug('Rate limiter cleanup completed');
    }, 60 * 60 * 1000); // Every hour
  }

  /**
   * Reset all counters (for testing)
   */
  reset() {
    this.hourlyCounters.clear();
    this.dailyCounters.clear();
    this.lastMessageTime.clear();
  }
}

/**
 * Express middleware for API rate limiting (protects endpoints)
 */
function apiRateLimitMiddleware(maxRequestsPerMinute = 60) {
  const requests = new Map();

  return (req, res, next) => {
    const ip = req.ip || req.connection.remoteAddress;
    const now = Date.now();
    const windowMs = 60 * 1000;

    if (!requests.has(ip)) {
      requests.set(ip, []);
    }

    const ipRequests = requests.get(ip).filter((t) => now - t < windowMs);
    ipRequests.push(now);
    requests.set(ip, ipRequests);

    if (ipRequests.length > maxRequestsPerMinute) {
      logger.warn('API rate limit exceeded', { ip, count: ipRequests.length });
      return res.status(429).json({
        success: false,
        error: 'too_many_requests',
        message: `Rate limit: ${maxRequestsPerMinute} requests per minute`,
      });
    }

    next();
  };
}

module.exports = { RateLimiter, apiRateLimitMiddleware };
