import type { Request } from 'express';
import rateLimit, { type RateLimitInfo } from 'express-rate-limit';
import { config } from '../config.js';
import { RateLimitError } from '../utils/exceptions.js';
import { Events, getEventBus } from '../events/index.js';
import { logger } from '../utils/logger.js';

/** Later rejections in the same window add no information, only load: each event is an audit row. */
const MAX_REPORTED_PER_WINDOW = 50;

/** Raises `security.rate_limit_exceeded`. The 429 answer does not wait for it. */
function reportRejection(req: Request): void {
  const info = (req as Request & { rateLimit?: RateLimitInfo }).rateLimit;
  if (!info || !req.ip || info.used - info.limit > MAX_REPORTED_PER_WINDOW) return;

  const publish = async (ipAddress: string) => getEventBus().publish(
    Events.rateLimitExceeded({
      ipAddress,
      endpoint: `${req.method} ${req.baseUrl}${req.path}`.slice(0, 200), // no query string: it may hold credentials
      limit: info.limit,
      resetAt: info.resetTime ?? new Date()
    })
  );
  publish(req.ip.replace(/^::ffff:/, '')).catch((err: Error) => {
    logger.error({ err }, 'Rate limit event not published');
  });
}

export const createRateLimiter = (options?: {
  windowMs?: number;
  max?: number;
  message?: string;
}) => {
  return rateLimit({
    windowMs: options?.windowMs ?? config.rateLimit.windowMs,
    max: options?.max ?? config.rateLimit.max,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (req, _res, next) => {
      reportRejection(req);
      next(new RateLimitError(options?.message ?? 'Too many requests, please try again later'));
    }
  });
};

export const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 5,
  message: 'Too many login attempts, please try again in 15 minutes'
});

export const apiRateLimiter = createRateLimiter();
