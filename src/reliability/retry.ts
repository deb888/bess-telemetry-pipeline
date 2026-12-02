export interface RetryOptions {
  maxAttempts: number;
  baseDelayMs: number;
  maxDelayMs: number;
  factor?: number;
  jitter?: number;
  shouldRetry?: (error: unknown) => boolean;
  onRetry?: (info: { attempt: number; delayMs: number; error: unknown }) => void;
  sleep?: (ms: number) => Promise<void>;
}

export class RetryExhaustedError extends Error {
  constructor(
    message: string,
    public readonly attempts: number,
    public readonly cause: unknown,
  ) {
    super(message);
    this.name = 'RetryExhaustedError';
  }
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function retryWithBackoff<T>(
  fn: (attempt: number) => Promise<T>,
  options: RetryOptions,
): Promise<T> {
  const {
    maxAttempts,
    baseDelayMs,
    maxDelayMs,
    factor = 2,
    jitter = 0.2,
    shouldRetry = () => true,
    onRetry,
    sleep = defaultSleep,
  } = options;

  if (maxAttempts < 1) throw new Error('maxAttempts must be >= 1');

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn(attempt);
    } catch (error) {
      lastError = error;
      if (attempt === maxAttempts || !shouldRetry(error)) break;

      const exponential = Math.min(maxDelayMs, baseDelayMs * factor ** (attempt - 1));
      const jitterRange = exponential * jitter;
      const delayMs = Math.max(0, exponential + (Math.random() * 2 - 1) * jitterRange);
      onRetry?.({ attempt, delayMs, error });
      await sleep(delayMs);
    }
  }

  throw new RetryExhaustedError(
    `Operation failed after ${maxAttempts} attempt(s)`,
    maxAttempts,
    lastError,
  );
}
