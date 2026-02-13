const { DeduplicationService } = require('../src/services/deduplication');

describe('DeduplicationService', () => {
  let dedup;

  beforeEach(() => {
    process.env.ENABLE_DEDUPLICATION = 'true';
    process.env.DEDUP_WINDOW_MINUTES = '5';
    dedup = new DeduplicationService({ maxEntries: 10 });
  });

  afterEach(() => {
    dedup.destroy();
    delete process.env.ENABLE_DEDUPLICATION;
    delete process.env.DEDUP_WINDOW_MINUTES;
  });

  test('should not flag first message as duplicate', () => {
    const result = dedup.check('+1234567890', 'Hello world');
    expect(result.isDuplicate).toBe(false);
    expect(result.hash).toBeTruthy();
  });

  test('should flag identical message as duplicate after recording', () => {
    const to = '+1234567890';
    const msg = 'Hello world';

    const first = dedup.check(to, msg);
    dedup.record(first.hash);

    const second = dedup.check(to, msg);
    expect(second.isDuplicate).toBe(true);
  });

  test('should not flag different messages as duplicates', () => {
    const to = '+1234567890';

    const first = dedup.check(to, 'Message 1');
    dedup.record(first.hash);

    const second = dedup.check(to, 'Message 2');
    expect(second.isDuplicate).toBe(false);
  });

  test('should not flag same message to different numbers as duplicate', () => {
    const msg = 'Hello world';

    const first = dedup.check('+1111111111', msg);
    dedup.record(first.hash);

    const second = dedup.check('+2222222222', msg);
    expect(second.isDuplicate).toBe(false);
  });

  test('should generate consistent hashes', () => {
    const hash1 = dedup.generateHash('+123', 'test');
    const hash2 = dedup.generateHash('+123', 'test');
    expect(hash1).toBe(hash2);
  });

  test('should evict oldest entry when max entries reached', () => {
    // Max entries is 10
    for (let i = 0; i < 12; i++) {
      const result = dedup.check('+1234567890', `Message ${i}`);
      dedup.record(result.hash);
    }

    const stats = dedup.getStats();
    expect(stats.entries).toBeLessThanOrEqual(10);
  });

  test('should return correct stats', () => {
    const stats = dedup.getStats();
    expect(stats.enabled).toBe(true);
    expect(stats.entries).toBe(0);
    expect(stats.maxEntries).toBe(10);
    expect(stats.windowMinutes).toBe(5);
  });

  test('should clear all entries', () => {
    const result = dedup.check('+123', 'test');
    dedup.record(result.hash);

    dedup.clear();
    const stats = dedup.getStats();
    expect(stats.entries).toBe(0);
  });

  test('should pass through when disabled', () => {
    dedup.destroy();
    process.env.ENABLE_DEDUPLICATION = 'false';
    const disabled = new DeduplicationService();

    const first = disabled.check('+123', 'test');
    disabled.record(first.hash);

    const second = disabled.check('+123', 'test');
    expect(second.isDuplicate).toBe(false);

    disabled.destroy();
  });
});
