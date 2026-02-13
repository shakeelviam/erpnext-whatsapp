const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcode = require('qrcode');
const { logger } = require('../utils/logger');
const { RateLimiter } = require('../middleware/rateLimit');
const { DeduplicationService } = require('./deduplication');
const { MessageQueue } = require('./messageQueue');

/**
 * Single WhatsApp Client Instance
 * Manages one whatsapp-web.js client with its own session, QR, and state.
 */
class WhatsAppInstance {
  constructor(name, sessionPath) {
    this.name = name;
    this.sessionPath = sessionPath;
    this.client = null;
    this.isReady = false;
    this.isInitializing = false;
    this.qrCode = null;
    this.qrCodeExpiry = null;
    this.reconnectAttempts = 0;
    this.maxReconnectAttempts = parseInt(process.env.MAX_RECONNECT_ATTEMPTS) || 10;
    this.startTime = Date.now();
    this.lastMessageTimestamp = null;
    this.consecutiveFailures = 0;
    this.onIncomingMessage = null;

    this.stats = {
      messagesSentToday: 0,
      messagesReceivedToday: 0,
      lastResetDate: new Date().toDateString(),
    };
  }

  async initialize() {
    if (this.isInitializing) {
      logger.warn(`[${this.name}] Already initializing`);
      return;
    }

    this.isInitializing = true;
    logger.info(`[${this.name}] Initializing WhatsApp client...`);

    const puppeteerArgs = (process.env.WHATSAPP_PUPPETEER_ARGS || '--no-sandbox,--disable-setuid-sandbox')
      .split(',')
      .map((a) => a.trim());

    this.client = new Client({
      authStrategy: new LocalAuth({
        clientId: this.name,
        dataPath: this.sessionPath,
      }),
      puppeteer: {
        headless: true,
        args: puppeteerArgs,
      },
    });

    this._setupEventHandlers();

    try {
      await this.client.initialize();
    } catch (error) {
      logger.error(`[${this.name}] Failed to initialize`, { error: error.message });
      this.isInitializing = false;
      this._scheduleReconnect();
    }
  }

  _setupEventHandlers() {
    this.client.on('qr', (qr) => {
      logger.info(`[${this.name}] QR code received - scan with WhatsApp app`);
      this.qrCode = qr;
      this.qrCodeExpiry = Date.now() + 45000;
      this.reconnectAttempts = 0;
    });

    this.client.on('ready', () => {
      logger.info(`[${this.name}] WhatsApp client is ready!`);
      this.isReady = true;
      this.isInitializing = false;
      this.qrCode = null;
      this.reconnectAttempts = 0;
      this.consecutiveFailures = 0;
    });

    this.client.on('authenticated', () => {
      logger.info(`[${this.name}] Authenticated`);
    });

    this.client.on('auth_failure', (msg) => {
      logger.error(`[${this.name}] Authentication failure`, { message: msg });
      this.isReady = false;
      this.isInitializing = false;
    });

    this.client.on('disconnected', (reason) => {
      logger.warn(`[${this.name}] Disconnected`, { reason });
      this.isReady = false;
      this.isInitializing = false;
      this._scheduleReconnect();
    });

    this.client.on('message', async (msg) => {
      this._resetDailyStats();
      this.stats.messagesReceivedToday++;

      logger.info(`[${this.name}] Incoming message`, {
        from: msg.from,
        body: msg.body ? msg.body.substring(0, 50) : '',
        type: msg.type,
      });

      if (this.onIncomingMessage) {
        try {
          await this.onIncomingMessage({
            from: msg.from.replace('@c.us', ''),
            message: msg.body,
            timestamp: new Date().toISOString(),
            message_id: msg.id._serialized,
            instance: this.name,
          });
        } catch (error) {
          logger.error(`[${this.name}] Error handling incoming message`, { error: error.message });
        }
      }
    });

    this.client.on('message_ack', (msg, ack) => {
      const ackStatuses = { '-1': 'error', 0: 'pending', 1: 'sent', 2: 'delivered', 3: 'read', 4: 'played' };
      logger.debug(`[${this.name}] Message ACK`, {
        messageId: msg.id._serialized,
        status: ackStatuses[ack] || `unknown(${ack})`,
      });
    });
  }

  async sendMessage(to, message) {
    if (!this.isReady) {
      return { success: false, error: 'whatsapp_not_connected' };
    }

    try {
      const chatId = to.includes('@c.us') ? to : `${to}@c.us`;
      const result = await this.client.sendMessage(chatId, message);

      this._resetDailyStats();
      this.stats.messagesSentToday++;
      this.lastMessageTimestamp = new Date().toISOString();
      this.consecutiveFailures = 0;

      logger.info(`[${this.name}] Message sent`, {
        messageId: result.id._serialized,
        to,
      });

      return {
        success: true,
        message_id: result.id._serialized,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      this.consecutiveFailures++;
      logger.error(`[${this.name}] Failed to send message`, {
        error: error.message,
        to,
        consecutiveFailures: this.consecutiveFailures,
      });
      return { success: false, error: 'send_failed', message: error.message };
    }
  }

  async getQRCode() {
    if (!this.qrCode) {
      if (this.isReady) {
        return { connected: true, message: 'Already connected to WhatsApp' };
      }
      return { connected: false, message: 'No QR code available. Initializing...' };
    }

    if (Date.now() > this.qrCodeExpiry) {
      return { connected: false, message: 'QR code expired. Waiting for new one...' };
    }

    try {
      const qrDataUrl = await qrcode.toDataURL(this.qrCode);
      return {
        connected: false,
        qr_code: qrDataUrl,
        expires_in_seconds: Math.max(0, Math.floor((this.qrCodeExpiry - Date.now()) / 1000)),
      };
    } catch (error) {
      logger.error(`[${this.name}] Failed to generate QR image`, { error: error.message });
      return { connected: false, qr_raw: this.qrCode };
    }
  }

  getHealth() {
    this._resetDailyStats();
    return {
      name: this.name,
      status: this.isReady ? 'connected' : (this.isInitializing ? 'initializing' : 'disconnected'),
      whatsapp_connected: this.isReady,
      uptime_seconds: Math.floor((Date.now() - this.startTime) / 1000),
      messages_sent_today: this.stats.messagesSentToday,
      messages_received_today: this.stats.messagesReceivedToday,
      last_message_timestamp: this.lastMessageTimestamp,
      consecutive_failures: this.consecutiveFailures,
      reconnect_attempts: this.reconnectAttempts,
      needs_qr_scan: !!this.qrCode && !this.isReady,
    };
  }

  async destroy() {
    logger.info(`[${this.name}] Destroying client...`);
    if (this.client) {
      try {
        await this.client.destroy();
      } catch (error) {
        logger.error(`[${this.name}] Error destroying client`, { error: error.message });
      }
    }
    this.isReady = false;
  }

  _scheduleReconnect() {
    if (this.reconnectAttempts >= this.maxReconnectAttempts) {
      logger.error(`[${this.name}] Max reconnection attempts reached.`, {
        attempts: this.reconnectAttempts,
      });
      return;
    }

    this.reconnectAttempts++;
    const delay = Math.min(5000 * Math.pow(2, this.reconnectAttempts - 1), 300000);

    logger.info(`[${this.name}] Scheduling reconnection`, {
      attempt: this.reconnectAttempts,
      delayMs: delay,
    });

    setTimeout(async () => {
      logger.info(`[${this.name}] Attempting reconnection`, { attempt: this.reconnectAttempts });
      try {
        if (this.client) {
          try { await this.client.destroy(); } catch (e) { /* ignore */ }
        }
        await this.initialize();
      } catch (error) {
        logger.error(`[${this.name}] Reconnection failed`, { error: error.message });
        this._scheduleReconnect();
      }
    }, delay);
  }

  _resetDailyStats() {
    const today = new Date().toDateString();
    if (this.stats.lastResetDate !== today) {
      this.stats.messagesSentToday = 0;
      this.stats.messagesReceivedToday = 0;
      this.stats.lastResetDate = today;
    }
  }
}

/**
 * WhatsApp Service Manager
 * Manages dual instances (outbound + inbound) with shared safety services.
 * - Outbound instance: sends messages to customers and owner
 * - Inbound instance: receives customer replies (separate number for risk isolation)
 * If dual mode is disabled, a single instance handles both.
 */
class WhatsAppService {
  constructor() {
    const sessionPath = process.env.WHATSAPP_SESSION_PATH || './data/sessions';
    const dualMode = process.env.DUAL_NUMBER_MODE === 'true';

    this.dualMode = dualMode;
    this.outbound = new WhatsAppInstance('outbound', sessionPath);

    if (dualMode) {
      this.inbound = new WhatsAppInstance('inbound', sessionPath);
      logger.info('Dual number mode ENABLED: separate outbound + inbound instances');
    } else {
      this.inbound = this.outbound; // same instance handles both
      logger.info('Single number mode: one instance for both sending and receiving');
    }

    // Shared safety services
    this.rateLimiter = new RateLimiter();
    this.deduplication = new DeduplicationService();
    this.messageQueue = new MessageQueue();
    this.messageQueue.setSendFunction(this._directSend.bind(this));

    this.startTime = Date.now();
  }

  async initialize() {
    await this.outbound.initialize();
    if (this.dualMode) {
      await this.inbound.initialize();
    }
  }

  /**
   * Send a message with all safety checks (uses outbound instance)
   */
  async sendMessage(to, message, metadata = {}) {
    const normalizedTo = this._normalizeNumber(to);
    if (!normalizedTo) {
      return { success: false, error: 'invalid_number', message: 'Invalid phone number format' };
    }

    // Check deduplication
    const dedupResult = this.deduplication.check(normalizedTo, message);
    if (dedupResult.isDuplicate) {
      return {
        success: false,
        error: 'duplicate_message',
        message: 'Duplicate message detected within deduplication window',
      };
    }

    // Check rate limit
    const rateLimitResult = this.rateLimiter.check(normalizedTo);
    if (!rateLimitResult.allowed) {
      const queueResult = this.messageQueue.enqueue(normalizedTo, message, metadata);
      return {
        success: false,
        error: 'rate_limit_exceeded',
        message: rateLimitResult.message,
        queued: queueResult.queued,
        estimated_send_time: new Date(Date.now() + (rateLimitResult.retryAfterMs || 60000)).toISOString(),
      };
    }

    // Check if outbound is connected
    if (!this.outbound.isReady) {
      const queueResult = this.messageQueue.enqueue(normalizedTo, message, metadata);
      return {
        success: false,
        error: 'whatsapp_not_connected',
        message: 'Outbound WhatsApp not connected. Message queued.',
        queued: queueResult.queued,
      };
    }

    // Human-like delay
    const delay = this.rateLimiter.getDelay();
    await new Promise((r) => setTimeout(r, delay));

    return this._directSend(normalizedTo, message, metadata);
  }

  async _directSend(to, message, metadata = {}) {
    const result = await this.outbound.sendMessage(to, message);

    if (result.success) {
      this.rateLimiter.record(to);
      this.deduplication.record(this.deduplication.generateHash(to, message));
    }

    return { ...result, queued: false };
  }

  /**
   * Get QR code for a specific instance
   * @param {string} instance - 'outbound' or 'inbound'
   */
  async getQRCode(instance = 'outbound') {
    const inst = instance === 'inbound' ? this.inbound : this.outbound;
    return inst.getQRCode();
  }

  /**
   * Get health for all instances
   */
  getHealth() {
    const rateLimitStatus = this.rateLimiter.getStatus();
    const queueStatus = this.messageQueue.getStatus();

    const health = {
      dual_mode: this.dualMode,
      uptime_seconds: Math.floor((Date.now() - this.startTime) / 1000),
      outbound: this.outbound.getHealth(),
      rate_limit: rateLimitStatus,
      queue: queueStatus,
      deduplication: this.deduplication.getStats(),
    };

    if (this.dualMode) {
      health.inbound = this.inbound.getHealth();
    }

    // Overall status
    health.status = this.outbound.isReady ? 'healthy' : 'degraded';
    if (this.dualMode && !this.inbound.isReady) {
      health.status = this.outbound.isReady ? 'partial' : 'disconnected';
    }
    if (!this.outbound.isReady && (!this.dualMode || !this.inbound.isReady)) {
      health.status = 'disconnected';
    }

    return health;
  }

  /**
   * Set callback for incoming messages (on the inbound instance)
   */
  setIncomingMessageHandler(callback) {
    this.inbound.onIncomingMessage = callback;
  }

  async destroy() {
    this.deduplication.destroy();
    await this.outbound.destroy();
    if (this.dualMode) {
      await this.inbound.destroy();
    }
  }

  _normalizeNumber(number) {
    if (!number) return null;
    let cleaned = number.replace(/[^\d+]/g, '');
    cleaned = cleaned.replace(/^\+/, '');
    if (cleaned.length < 7 || cleaned.length > 15) {
      logger.warn('Invalid phone number', { length: cleaned.length });
      return null;
    }
    return cleaned;
  }
}

module.exports = { WhatsAppService, WhatsAppInstance };
