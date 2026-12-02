import { describe, expect, it, vi } from 'vitest';
import { CircuitBreaker, CircuitOpenError } from '../../src/reliability/circuit-breaker.js';

describe('CircuitBreaker', () => {
  it('opens after the failure threshold and blocks calls', async () => {
    let now = 0;
    const onStateChange = vi.fn();
    const breaker = new CircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 100,
      now: () => now,
      onStateChange,
    });
    const failing = () => Promise.reject(new Error('down'));

    await expect(breaker.execute(failing)).rejects.toThrow('down');
    await expect(breaker.execute(failing)).rejects.toThrow('down');
    expect(breaker.getState()).toBe('OPEN');
    await expect(breaker.execute(() => Promise.resolve(1))).rejects.toBeInstanceOf(
      CircuitOpenError,
    );
    expect(onStateChange).toHaveBeenCalledWith('CLOSED', 'OPEN');
  });

  it('recovers through half-open after cooldown', async () => {
    let now = 0;
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 50,
      successThreshold: 2,
      now: () => now,
    });
    await expect(breaker.execute(() => Promise.reject(new Error('x')))).rejects.toThrow();
    now = 51;
    expect(breaker.getState()).toBe('HALF_OPEN');
    await expect(breaker.execute(() => Promise.resolve('a'))).resolves.toBe('a');
    expect(breaker.getState()).toBe('HALF_OPEN');
    await expect(breaker.execute(() => Promise.resolve('b'))).resolves.toBe('b');
    expect(breaker.getState()).toBe('CLOSED');
  });

  it('re-trips when a half-open trial fails', async () => {
    let now = 0;
    const breaker = new CircuitBreaker({
      failureThreshold: 1,
      cooldownMs: 10,
      now: () => now,
    });
    await expect(breaker.execute(() => Promise.reject(new Error('x')))).rejects.toThrow();
    now = 11;
    await expect(breaker.execute(() => Promise.reject(new Error('still down')))).rejects.toThrow();
    expect(breaker.getState()).toBe('OPEN');
  });
});
