import { Router, Request, Response, NextFunction } from 'express';
import { resolve, TOKENS } from '../di/index.js';
import { IReadinessService } from '../services/readiness.service.interface.js';
import { ServiceUnavailableError } from '../utils/exceptions.js';
import { logger } from '../utils/logger.js';

const router = Router();

router.get('/', (_req: Request, res: Response) => {
  res.json({
    status: 'healthy',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
    memory: process.memoryUsage()
  });
});

// Never checks MySQL or Redis: a restart of this process would not bring them back.
router.get('/live', (_req: Request, res: Response) => {
  res.json({
    status: 'alive',
    timestamp: new Date().toISOString()
  });
});

/** 200 while MySQL and Redis answer, otherwise 503. */
export const readiness = async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { ready, checks } = await resolve<IReadinessService>(TOKENS.ReadinessService).check();
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not ready',
      checks,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    logger.error({ err: error }, 'Readiness check failed'); // for example DATABASE_URL is not set
    next(new ServiceUnavailableError('Not ready'));
  }
};

router.get('/ready', readiness);

export default router;
