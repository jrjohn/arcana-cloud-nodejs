import { Router, Request, Response, NextFunction } from 'express';
import { tokenRequired, roleRequired } from '../middleware/auth.middleware.js';
import { successResponse } from '../utils/response.js';
import { resolve, TOKENS } from '../di/index.js';
import { IEventAdminService } from '../services/event-admin.service.interface.js';
import { UserRole } from '../models/user.model.js';
import { logger } from '../utils/logger.js';

const DEFAULT_REPLAY_LIMIT = 100;
const MAX_REPLAY_LIMIT = 500;

const router = Router();
const getService = () => resolve<IEventAdminService>(TOKENS.EventAdminService);

router.use(tokenRequired, roleRequired([UserRole.ADMIN]));

router.get('/', async (req: Request, res: Response, next: NextFunction) => {
  try {
    res.json(successResponse(await getService().getStatus(), 'Event queue status', req.requestId));
  } catch (error) {
    next(error);
  }
});

router.post('/replay', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const requested = Number.parseInt(req.query.limit as string) || DEFAULT_REPLAY_LIMIT;
    const limit = Math.min(Math.max(requested, 1), MAX_REPLAY_LIMIT);
    const result = await getService().replayFailed(limit);
    logger.info({ adminId: req.user?.id, ...result }, 'Failed events replayed');
    res.json(successResponse(result, 'Failed events replayed', req.requestId));
  } catch (error) {
    next(error);
  }
});

export default router;
