import { describe, expect, it, vi } from 'vitest';
import { retryWithBackoff, RetryExhaustedError } from '../../src/reliability/retry.js';

describe('retryWithBackoff', () => {
  it('returns on first success', async () => {
    const fn = vi.fn().mockResolvedValue('ok');
    await expect(
      retryWithBackoff(fn, { maxAttempts: 5, baseDelayMs: 1, maxDelayMs: 5, sleep: async () => {} }),
    ).resolves.toBe('ok');
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('retries with capped delays and eventually succeeds', async () => {
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('first'))
      .mockRejectedValueOnce(new Error('second'))
      .mockResolvedValue('ok');
    const sleeps: number[] = [];
    const result = await retryWithBackoff(fn, {
      maxAttempts: 5,
      baseDelayMs: 10,
      maxDelayMs: 12,
      jitter: 0,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    expect(result).toBe('ok');
    expect(fn).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([10, 12]);
  });

  it('throws RetryExhaustedError after max attempts', async () => {
    const error = new Error('down');
    const fn = vi.fn().mockRejectedValue(error);
    await expect(
      retryWithBackoff(fn, {
        maxAttempts: 3,
        baseDelayMs: 1,
        maxDelayMs: 1,
        shouldRetry: () => false,
        sleep: async () => {},
      }),
    ).rejects.toBeInstanceOf(RetryExhaustedError);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('reports each retry through onRetry', async () => {
    const onRetry = vi.fn();
    const fn = vi
      .fn()
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValue('done');
    await retryWithBackoff(fn, {
      maxAttempts: 2,
      baseDelayMs: 1,
      maxDelayMs: 2,
      onRetry,
      sleep: async () => {},
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry.mock.calls[0]?.[0]).toMatchObject({ attempt: 1 });
  });
});
