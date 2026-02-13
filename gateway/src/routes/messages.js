const express = require('express');
const { logger } = require('../utils/logger');

/**
 * Create message routes
 * @param {import('../services/whatsapp').WhatsAppService} whatsappService
 */
function createMessageRoutes(whatsappService) {
  const router = express.Router();

  /**
   * POST /send-message
   * Send a WhatsApp message via the outbound instance
   */
  router.post('/send-message', async (req, res) => {
    const { to, message, metadata } = req.body;

    if (!to || !message) {
      return res.status(400).json({
        success: false,
        error: 'validation_error',
        message: 'Both "to" and "message" fields are required',
      });
    }

    if (message.length > 65000) {
      return res.status(400).json({
        success: false,
        error: 'validation_error',
        message: 'Message exceeds maximum length of 65000 characters',
      });
    }

    try {
      const result = await whatsappService.sendMessage(to, message, metadata || {});

      if (result.success) {
        return res.status(200).json(result);
      }

      const statusMap = {
        rate_limit_exceeded: 429,
        duplicate_message: 409,
        whatsapp_not_connected: 503,
        invalid_number: 400,
        send_failed: 500,
      };

      const httpStatus = statusMap[result.error] || 500;
      return res.status(httpStatus).json(result);
    } catch (error) {
      logger.error('Unexpected error in send-message', { error: error.message, stack: error.stack });
      return res.status(500).json({
        success: false,
        error: 'internal_error',
        message: 'An unexpected error occurred',
      });
    }
  });

  /**
   * GET /health
   * Health check — returns status of all instances
   */
  router.get('/health', (req, res) => {
    const health = whatsappService.getHealth();
    const httpStatus = health.status === 'healthy' ? 200 : (health.status === 'disconnected' ? 503 : 200);
    return res.status(httpStatus).json(health);
  });

  /**
   * GET /qr/:instance
   * Get QR code for a specific instance (outbound or inbound)
   * Also supports GET /qr (defaults to outbound)
   */
  router.get('/qr/:instance?', async (req, res) => {
    const instance = req.params.instance || 'outbound';

    if (instance !== 'outbound' && instance !== 'inbound') {
      return res.status(400).json({
        success: false,
        error: 'validation_error',
        message: 'Instance must be "outbound" or "inbound"',
      });
    }

    // If requesting inbound but not in dual mode, return error
    if (instance === 'inbound' && !whatsappService.dualMode) {
      return res.status(400).json({
        success: false,
        error: 'not_available',
        message: 'Dual number mode is not enabled. Only outbound instance is available.',
      });
    }

    try {
      const qrData = await whatsappService.getQRCode(instance);
      qrData.instance = instance;

      if (qrData.connected) {
        return res.status(200).json(qrData);
      }
      if (qrData.qr_code) {
        return res.status(200).json(qrData);
      }
      return res.status(202).json(qrData);
    } catch (error) {
      logger.error('Error getting QR code', { error: error.message, instance });
      return res.status(500).json({
        success: false,
        error: 'qr_generation_failed',
        message: error.message,
      });
    }
  });

  /**
   * GET /queue
   * Get message queue status
   */
  router.get('/queue', (req, res) => {
    const status = whatsappService.messageQueue.getStatus();
    const items = req.query.details === 'true' ? whatsappService.messageQueue.getItems() : undefined;
    return res.status(200).json({ ...status, items });
  });

  /**
   * POST /queue/clear
   * Clear the message queue (emergency use)
   */
  router.post('/queue/clear', (req, res) => {
    const dropped = whatsappService.messageQueue.clear();
    return res.status(200).json({
      success: true,
      message: `Queue cleared. ${dropped} messages dropped.`,
    });
  });

  return router;
}

module.exports = { createMessageRoutes };
