const { logger } = require('../utils/logger');

/**
 * In-Memory Message Queue with retry support
 * Queues messages when rate limited or WhatsApp is disconnected.
 * Processes them with exponential backoff retry logic.
 */
class MessageQueue {
  constructor(options = {}) {
    this.queue = [];
    this.processing = false;
    this.maxRetries = parseInt(process.env.MAX_RETRY_ATTEMPTS) || options.maxRetries || 3;
    this.maxQueueSize = options.maxQueueSize || 10000;
    this.sendFunction = options.sendFunction || null;

    // Stats
    this.stats = {
      totalQueued: 0,
      totalProcessed: 0,
      totalFailed: 0,
    };

    logger.info('Message queue initialized', {
      maxRetries: this.maxRetries,
      maxQueueSize: this.maxQueueSize,
    });
  }

  /**
   * Set the send function (called when processing queue items)
   * @param {Function} fn - async function(to, message, metadata) => { success, message_id }
   */
  setSendFunction(fn) {
    this.sendFunction = fn;
  }

  /**
   * Add a message to the queue
   * @param {string} to - Recipient number
   * @param {string} message - Message content
   * @param {object} metadata - Additional metadata
   * @returns {{ queued: boolean, position: number }}
   */
  enqueue(to, message, metadata = {}) {
    if (this.queue.length >= this.maxQueueSize) {
      logger.error('Message queue full, dropping message', { queueSize: this.queue.length });
      return { queued: false, reason: 'queue_full' };
    }

    const item = {
      id: `msg_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
      to,
      message,
      metadata,
      retryCount: 0,
      createdAt: Date.now(),
      nextRetryAt: Date.now(),
      status: 'pending',
    };

    this.queue.push(item);
    this.stats.totalQueued++;

    logger.info('Message queued', {
      id: item.id,
      queuePosition: this.queue.length,
      metadata: item.metadata,
    });

    // Start processing if not already running
    this._scheduleProcessing();

    return { queued: true, position: this.queue.length, id: item.id };
  }

  /**
   * Process the next item in the queue
   */
  async processNext() {
    if (!this.sendFunction) {
      logger.error('No send function configured for message queue');
      return;
    }

    const now = Date.now();
    const readyIndex = this.queue.findIndex(
      (item) => item.status === 'pending' && item.nextRetryAt <= now
    );

    if (readyIndex === -1) {
      this.processing = false;
      return;
    }

    const item = this.queue[readyIndex];
    item.status = 'processing';

    try {
      const result = await this.sendFunction(item.to, item.message, item.metadata);

      if (result.success) {
        // Remove from queue on success
        this.queue.splice(readyIndex, 1);
        this.stats.totalProcessed++;
        logger.info('Queued message sent successfully', {
          id: item.id,
          messageId: result.message_id,
        });
      } else {
        this._handleRetry(item, readyIndex, result.error || 'Send failed');
      }
    } catch (error) {
      this._handleRetry(item, readyIndex, error.message);
    }

    // Continue processing
    this._scheduleProcessing();
  }

  /**
   * Get queue status
   */
  getStatus() {
    return {
      pending: this.queue.filter((i) => i.status === 'pending').length,
      processing: this.queue.filter((i) => i.status === 'processing').length,
      total: this.queue.length,
      stats: { ...this.stats },
    };
  }

  /**
   * Get all queued items (for admin view)
   */
  getItems() {
    return this.queue.map((item) => ({
      id: item.id,
      status: item.status,
      retryCount: item.retryCount,
      createdAt: new Date(item.createdAt).toISOString(),
      nextRetryAt: new Date(item.nextRetryAt).toISOString(),
      metadata: item.metadata,
    }));
  }

  /**
   * Clear the queue (for testing or emergency)
   */
  clear() {
    const count = this.queue.length;
    this.queue = [];
    logger.warn('Message queue cleared', { droppedMessages: count });
    return count;
  }

  // --- Private helpers ---

  _handleRetry(item, index, errorMessage) {
    item.retryCount++;

    if (item.retryCount >= this.maxRetries) {
      // Max retries reached - remove from queue and log failure
      this.queue.splice(index, 1);
      this.stats.totalFailed++;
      logger.error('Message permanently failed after max retries', {
        id: item.id,
        retryCount: item.retryCount,
        error: errorMessage,
        metadata: item.metadata,
      });
    } else {
      // Exponential backoff: 5s, 15s, 45s
      const backoffMs = 5000 * Math.pow(3, item.retryCount - 1);
      item.nextRetryAt = Date.now() + backoffMs;
      item.status = 'pending';
      logger.warn('Message retry scheduled', {
        id: item.id,
        retryCount: item.retryCount,
        nextRetryIn: `${backoffMs / 1000}s`,
        error: errorMessage,
      });
    }
  }

  _scheduleProcessing() {
    if (this.processing) return;

    const nextItem = this.queue.find((i) => i.status === 'pending');
    if (!nextItem) return;

    this.processing = true;
    const delay = Math.max(0, nextItem.nextRetryAt - Date.now());

    setTimeout(async () => {
      await this.processNext();
    }, delay);
  }
}

module.exports = { MessageQueue };
