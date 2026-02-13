require('dotenv').config();

const express = require('express');
const { logger } = require('./utils/logger');
const { WhatsAppService } = require('./services/whatsapp');
const { createMessageRoutes } = require('./routes/messages');
const { authMiddleware } = require('./middleware/auth');
const { apiRateLimitMiddleware } = require('./middleware/rateLimit');

const PORT = parseInt(process.env.PORT) || 3000;
const NODE_ENV = process.env.NODE_ENV || 'development';

// Initialize Express app
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// Trust proxy (for correct IP in rate limiting behind nginx)
app.set('trust proxy', 1);

// CORS - allow ERPNext UI to call gateway APIs
app.use((req, res, next) => {
  const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS || 'https://sa7ba.com').split(',');
  const origin = req.headers.origin;
  if (origin && allowedOrigins.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Max-Age', '86400');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// Initialize WhatsApp service (dual or single mode based on env)
const whatsappService = new WhatsAppService();

// --- Routes ---

// Public routes (no auth required)
app.get('/', (req, res) => {
  res.json({
    name: 'WhatsApp Gateway for ERPNext',
    version: '1.0.0',
    dual_mode: whatsappService.dualMode,
    status: whatsappService.getHealth().status,
  });
});

// Apply API rate limiting and auth to all API routes
app.use(apiRateLimitMiddleware(60));
app.use(authMiddleware);

// Mount authenticated routes
app.use('/', createMessageRoutes(whatsappService));

// --- Incoming message webhook (forwards to ERPNext) ---

async function forwardToERPNext(messageData) {
  const webhookUrl = process.env.ERPNEXT_WEBHOOK_URL;
  const apiKey = process.env.ERPNEXT_API_KEY;
  const apiSecret = process.env.ERPNEXT_API_SECRET;

  if (!webhookUrl) {
    logger.warn('ERPNEXT_WEBHOOK_URL not configured, skipping message forwarding');
    return;
  }

  try {
    const response = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey && apiSecret
          ? { Authorization: `token ${apiKey}:${apiSecret}` }
          : {}),
      },
      body: JSON.stringify(messageData),
    });

    if (!response.ok) {
      const text = await response.text();
      logger.error('ERPNext webhook returned error', {
        status: response.status,
        body: text.substring(0, 200),
      });
    } else {
      logger.info('Message forwarded to ERPNext', { messageId: messageData.message_id });
    }
  } catch (error) {
    logger.error('Failed to forward message to ERPNext', { error: error.message });
  }
}

// Set the incoming message handler
whatsappService.setIncomingMessageHandler(forwardToERPNext);

// --- Error handling ---

app.use((err, req, res, next) => {
  logger.error('Unhandled error', { error: err.message, stack: err.stack, path: req.path });
  res.status(500).json({
    success: false,
    error: 'internal_error',
    message: NODE_ENV === 'production' ? 'Internal server error' : err.message,
  });
});

app.use((req, res) => {
  res.status(404).json({
    success: false,
    error: 'not_found',
    message: `Route ${req.method} ${req.path} not found`,
  });
});

// --- Start server ---

async function start() {
  try {
    const server = app.listen(PORT, () => {
      logger.info(`WhatsApp Gateway started`, {
        port: PORT,
        env: NODE_ENV,
        dualMode: whatsappService.dualMode,
        pid: process.pid,
      });
    });

    // Initialize WhatsApp client(s)
    await whatsappService.initialize();

    // Graceful shutdown
    const shutdown = async (signal) => {
      logger.info(`Received ${signal}. Shutting down gracefully...`);
      server.close(async () => {
        await whatsappService.destroy();
        logger.info('Server shut down complete');
        process.exit(0);
      });

      setTimeout(() => {
        logger.error('Forced shutdown after timeout');
        process.exit(1);
      }, 10000);
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    process.on('uncaughtException', (error) => {
      logger.error('Uncaught exception', { error: error.message, stack: error.stack });
    });

    process.on('unhandledRejection', (reason, promise) => {
      logger.error('Unhandled rejection', { reason: String(reason) });
    });

  } catch (error) {
    logger.error('Failed to start server', { error: error.message, stack: error.stack });
    process.exit(1);
  }
}

start();

module.exports = { app, whatsappService };
