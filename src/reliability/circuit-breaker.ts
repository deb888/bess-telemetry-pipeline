export type BreakerState = 'CLOSED' | 'OPEN' | 'HALF_OPEN';

export class CircuitOpenError extends Error {
  constructor(public readonly cooldownRemainingMs: number) {
    super(`Circuit breaker is OPEN; retry in ${Math.ceil(cooldownRemainingMs)}ms`);
    this.name = 'CircuitOpenError';
  }
}

export interface CircuitBreakerOptions {
  failureThreshold: number;
  cooldownMs: number;
  successThreshold?: number;
  now?: () => number;
  onStateChange?: (from: BreakerState, to: BreakerState) => void;
}

export class CircuitBreaker {
  private state: BreakerState = 'CLOSED';
  private failures = 0;
  private successes = 0;
  private openedAt = 0;
  private trialInFlight = false;

  private readonly now: () => number;
  private readonly successThreshold: number;

  constructor(private readonly options: CircuitBreakerOptions) {
    this.now = options.now ?? Date.now;
    this.successThreshold = options.successThreshold ?? 1;
  }

  getState(): BreakerState {
    if (this.state === 'OPEN' && this.now() - this.openedAt >= this.options.cooldownMs) {
      return 'HALF_OPEN';
    }
    return this.state;
  }

  reset(): void {
    this.transition('CLOSED');
    this.failures = 0;
    this.successes = 0;
    this.trialInFlight = false;
  }

  async execute<T>(fn: () => Promise<T>): Promise<T> {
    const state = this.getState();
    if (state === 'OPEN') {
      throw new CircuitOpenError(this.options.cooldownMs - (this.now() - this.openedAt));
    }
    if (state === 'HALF_OPEN') {
      if (this.trialInFlight) throw new CircuitOpenError(0);
      this.trialInFlight = true;
      try {
        const result = await fn();
        this.onSuccess();
        return result;
      } catch (error) {
        this.trip();
        throw error;
      } finally {
        this.trialInFlight = false;
      }
    }

    try {
      const result = await fn();
      this.failures = 0;
      return result;
    } catch (error) {
      this.failures += 1;
      if (this.failures >= this.options.failureThreshold) this.trip();
      throw error;
    }
  }

  private onSuccess(): void {
    this.successes += 1;
    if (this.successes >= this.successThreshold) this.reset();
  }

  private trip(): void {
    const from = this.state;
    this.state = 'OPEN';
    this.openedAt = this.now();
    this.failures = 0;
    this.successes = 0;
    if (from !== 'OPEN') this.options.onStateChange?.(from, 'OPEN');
  }

  private transition(next: BreakerState): void {
    const from = this.state;
    this.state = next;
    if (from !== next) this.options.onStateChange?.(from, next);
  }
}
