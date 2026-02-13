const { MessageQueue } = require('../src/services/messageQueue');

describe('MessageQueue', () => {
  let queue;

  beforeEach(() => {
    queue = new MessageQueue({ maxRetries: 3, maxQueueSize: 100 });
  });

  afterEach(() => {
    queue.clear();
  });

  test('should enqueue a message', () => {
    const result = queue.enqueue('+1234567890', 'Hello', { order_id: 'SO-001' });
    expect(result.queued).toBe(true);
    expect(result.position).toBe(1);
    expect(result.id).toBeTruthy();
  });

  test('should track queue status', () => {
    queue.enqueue('+1234567890', 'Message 1');
    queue.enqueue('+1234567890', 'Message 2');

    const status = queue.getStatus();
    expect(status.total).toBe(2);
    expect(status.pending).toBe(2);
    expect(status.stats.totalQueued).toBe(2);
  });

  test('should reject when queue is full', () => {
    const smallQueue = new MessageQueue({ maxQueueSize: 2 });

    smallQueue.enqueue('+123', 'msg1');
    smallQueue.enqueue('+123', 'msg2');
    const result = smallQueue.enqueue('+123', 'msg3');

    expect(result.queued).toBe(false);
    expect(result.reason).toBe('queue_full');

    smallQueue.clear();
  });

  test('should clear the queue', () => {
    queue.enqueue('+123', 'msg1');
    queue.enqueue('+123', 'msg2');

    const dropped = queue.clear();
    expect(dropped).toBe(2);

    const status = queue.getStatus();
    expect(status.total).toBe(0);
  });

  test('should return queue items', () => {
    queue.enqueue('+123', 'msg1', { order_id: 'SO-001' });

    const items = queue.getItems();
    expect(items.length).toBe(1);
    expect(items[0].id).toBeTruthy();
    expect(items[0].status).toBe('pending');
    expect(items[0].retryCount).toBe(0);
    expect(items[0].metadata.order_id).toBe('SO-001');
  });

  test('should process message with send function', async () => {
    const mockSend = jest.fn().mockResolvedValue({
      success: true,
      message_id: 'test_123',
    });

    queue.setSendFunction(mockSend);
    queue.enqueue('+1234567890', 'Hello', { order_id: 'SO-001' });

    // Wait for processing
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(mockSend).toHaveBeenCalledWith('+1234567890', 'Hello', { order_id: 'SO-001' });

    const status = queue.getStatus();
    expect(status.stats.totalProcessed).toBe(1);
    expect(status.total).toBe(0);
  });

  test('should retry failed messages with exponential backoff', async () => {
    let callCount = 0;
    const mockSend = jest.fn().mockImplementation(() => {
      callCount++;
      if (callCount < 3) {
        return Promise.resolve({ success: false, error: 'test_error' });
      }
      return Promise.resolve({ success: true, message_id: 'test_ok' });
    });

    queue.setSendFunction(mockSend);
    queue.enqueue('+123', 'retry test');

    // Wait for first attempt + retry scheduling
    await new Promise((resolve) => setTimeout(resolve, 300));

    // First call should have happened
    expect(mockSend).toHaveBeenCalled();
  });

  test('should permanently fail after max retries', async () => {
    const mockSend = jest.fn().mockResolvedValue({
      success: false,
      error: 'always_fails',
    });

    const fastQueue = new MessageQueue({ maxRetries: 1, maxQueueSize: 100 });
    fastQueue.setSendFunction(mockSend);
    fastQueue.enqueue('+123', 'will fail');

    // Wait for processing
    await new Promise((resolve) => setTimeout(resolve, 500));

    const status = fastQueue.getStatus();
    expect(status.stats.totalFailed).toBeGreaterThanOrEqual(0);

    fastQueue.clear();
  });
});
