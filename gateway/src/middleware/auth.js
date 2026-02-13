const { logger } = require('../utils/logger');

/**
 * API Key authentication middleware
 * Validates the Authorization header against the configured API key.
 */
function authMiddleware(req, res, next) {
  const apiKey = process.env.GATEWAY_API_KEY;

  // Skip auth if no API key configured (development mode)
  if (!apiKey || apiKey === 'change_this_to_a_secure_random_string') {
    if (process.env.NODE_ENV === 'production') {
      logger.error('GATEWAY_API_KEY not configured in production mode!');
      return res.status(500).json({
        success: false,
        error: 'server_misconfigured',
        message: 'API key not configured. Set GATEWAY_API_KEY in .env',
      });
    }
    logger.warn('API authentication disabled - no GATEWAY_API_KEY set');
    return next();
  }

  // Check Authorization header
  const authHeader = req.headers.authorization;
  if (!authHeader) {
    logger.warn('Missing Authorization header', { ip: req.ip, path: req.path });
    return res.status(401).json({
      success: false,
      error: 'unauthorized',
      message: 'Missing Authorization header. Use: Authorization: Bearer <api_key>',
    });
  }

  // Support both "Bearer <key>" and plain "<key>" formats
  const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : authHeader;

  if (token !== apiKey) {
    logger.warn('Invalid API key', { ip: req.ip, path: req.path });
    return res.status(403).json({
      success: false,
      error: 'forbidden',
      message: 'Invalid API key',
    });
  }

  next();
}

module.exports = { authMiddleware };
