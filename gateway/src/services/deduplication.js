const crypto = require('crypto');
const { logger } = require('../utils/logger');

/**
 * Message Deduplication Service
 * Prevents duplicate messages within a configurable time window.
 * Uses in-memory cache with configurable max entries.
 */
class DeduplicationService {
  constructor(options = {}) {
    this.enabled = process.env.ENABLE_DEDUPLICATION !== 'false';
    this.windowMs = (parseInt(process.env.DEDUP_WINDOW_MINUTES) || options.windowMinutes || 5) * 60 * 1000;
    this.maxEntries = options.maxEntries || 1000;
    this.cache = new Map();

    if (this.enabled) {
      // Cleanup expired entries every minute
      this._cleanupInterval = setInterval(() => this._cleanup(), 60 * 1000);
      logger.info('Deduplication service initialized', {
        windowMs: this.windowMs,
        maxEntries: this.maxEntries,
      });
    } else {
      logger.info('Deduplication service disabled');
    }
  }

  /**
   * Generate a hash for a message (recipient + content)
   * @param {string} to - Recipient number
   * @param {string} message - Message content
   * @returns {string} SHA256 hash
   */
  generateHash(to, message) {
    return crypto.createHash('sha256').update(`${to}:${message}`).digest('hex');
  }

  /**
   * Check if a message is a duplicate
   * @param {string} to - Recipient number
   * @param {string} message - Message content
   * @returns {{ isDuplicate: boolean, hash: string }}
   */
  check(to, message) {
    if (!this.enabled) {
      return { isDuplicate: false, hash: this.generateHash(to, message) };
    }

    const hash = this.generateHash(to, message);
    const existing = this.cache.get(hash);

    if (existing && Date.now() - existing.timestamp < this.windowMs) {
      logger.warn('Duplicate message detected', {
        hash: hash.substring(0, 12),
        originalTimestamp: new Date(existing.timestamp).toISOString(),
      });
      return { isDuplicate: true, hash };
    }

    return { isDuplicate: false, hash };
  }

  /**
   * Record a sent message hash
   * @param {string} hash - Message hash
   */
  record(hash) {
    if (!this.enabled) return;

    // Enforce max entries limit
    if (this.cache.size >= this.maxEntries) {
      this._evictOldest();
    }

    this.cache.set(hash, { timestamp: Date.now() });
  }

  /**
   * Get cache stats
   */
  getStats() {
    return {
      enabled: this.enabled,
      entries: this.cache.size,
      maxEntries: this.maxEntries,
      windowMinutes: this.windowMs / 60000,
    };
  }

  /**
   * Clear all entries (for testing)
   */
  clear() {
    this.cache.clear();
  }

  /**
   * Destroy the service (stop cleanup interval)
   */
  destroy() {
    if (this._cleanupInterval) {
      clearInterval(this._cleanupInterval);
    }
  }

  // --- Private helpers ---

  _cleanup() {
    const now = Date.now();
    let removed = 0;
    for (const [hash, entry] of this.cache) {
      if (now - entry.timestamp >= this.windowMs) {
        this.cache.delete(hash);
        removed++;
      }
    }
    if (removed > 0) {
      logger.debug('Deduplication cleanup', { removed, remaining: this.cache.size });
    }
  }

  _evictOldest() {
    let oldestKey = null;
    let oldestTime = Infinity;
    for (const [hash, entry] of this.cache) {
      if (entry.timestamp < oldestTime) {
        oldestTime = entry.timestamp;
        oldestKey = hash;
      }
    }
    if (oldestKey) {
      this.cache.delete(oldestKey);
    }
  }
}

module.exports = { DeduplicationService };
