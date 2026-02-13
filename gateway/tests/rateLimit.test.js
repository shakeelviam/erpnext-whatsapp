const { RateLimiter } = require('../src/middleware/rateLimit');

describe('RateLimiter', () => {
  let limiter;

  beforeEach(() => {
    // Use low limits for testing
    process.env.RATE_LIMIT_HOURLY = '5';
    process.env.RATE_LIMIT_DAILY = '10';
    process.env.MIN_MESSAGE_DELAY_MS = '100';
    process.env.MESSAGE_DELAY_VARIANCE_MS = '50';
    limiter = new RateLimiter();
  });

  afterEach(() => {
    limiter.reset();
    delete process.env.RATE_LIMIT_HOURLY;
    delete process.env.RATE_LIMIT_DAILY;
    delete process.env.MIN_MESSAGE_DELAY_MS;
    delete process.env.MESSAGE_DELAY_VARIANCE_MS;
  });

  test('should allow messages within hourly limit', () => {
    const result = limiter.check('+1234567890');
    expect(result.allowed).toBe(true);
    expect(result.remaining.hourly).toBe(5);
    expect(result.remaining.daily).toBe(10);
  });

  test('should block messages when hourly limit reached', () => {
    const number = '+1234567890';
    for (let i = 0; i < 5; i++) {
      limiter.record(number);
    }

    const result = limiter.check(number);
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('hourly_limit_exceeded');
    expect(result.remaining.hourly).toBe(0);
  });

  test('should block messages when daily limit reached', () => {
    const number = '+9876543210';
    // Set hourly limit high so we hit daily first
    limiter.hourlyLimit = 100;

    for (let i = 0; i < 10; i++) {
      limiter.record(number);
    }

    const result = limiter.check(number);
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('daily_limit_exceeded');
    expect(result.remaining.daily).toBe(0);
  });

  test('should enforce minimum delay between messages', () => {
    const number = '+1111111111';
    limiter.record(number);

    const result = limiter.check(number);
    expect(result.allowed).toBe(false);
    expect(result.reason).toBe('min_delay_not_met');
    expect(result.retryAfterMs).toBeGreaterThan(0);
  });

  test('should track different numbers independently', () => {
    const number1 = '+1111111111';
    const number2 = '+2222222222';

    for (let i = 0; i < 5; i++) {
      limiter.record(number1);
    }

    const result1 = limiter.check(number1);
    expect(result1.allowed).toBe(false);

    const result2 = limiter.check(number2);
    expect(result2.allowed).toBe(true);
  });

  test('should return correct status', () => {
    limiter.record('+1234567890');
    limiter.record('+1234567890');

    const status = limiter.getStatus();
    expect(status.hourly_limit).toBe(5);
    expect(status.daily_limit).toBe(10);
    expect(status.hourly_sent).toBeGreaterThanOrEqual(0);
    expect(status.daily_sent).toBeGreaterThanOrEqual(0);
  });

  test('should generate delay with variance', () => {
    const delays = new Set();
    for (let i = 0; i < 20; i++) {
      delays.add(limiter.getDelay());
    }
    // With variance, we should get multiple different values
    expect(delays.size).toBeGreaterThan(1);
  });

  test('should reset counters', () => {
    limiter.record('+1234567890');
    limiter.reset();

    const result = limiter.check('+1234567890');
    expect(result.allowed).toBe(true);
    expect(result.remaining.hourly).toBe(5);
  });
});
