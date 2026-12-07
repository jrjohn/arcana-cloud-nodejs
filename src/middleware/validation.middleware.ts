import { Request, Response, NextFunction } from 'express';
import { ZodObject, ZodError } from 'zod';
import { ValidationError } from '../utils/exceptions.js';

export const validateSchema = (schema: ZodObject) => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      const parsed = await schema.parseAsync({
        body: req.body,
        query: req.query,
        params: req.params
      }) as { body?: unknown };
      // Hand downstream only what the schema accepted (unknown keys stripped / rejected by
      // .strict()), never the raw client payload — otherwise extra fields reach the DB (mass assignment).
      if (schema.shape.body !== undefined) {
        req.body = parsed.body;
      }
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const details: Record<string, string> = {};
        error.issues.forEach(err => {
          const path = err.path.slice(1).join('.');
          details[path] = err.message;
        });
        next(new ValidationError('Validation failed', details));
      } else {
        next(error);
      }
    }
  };
};

export const validatePagination = (options: { maxPerPage?: number } = {}) => {
  const { maxPerPage = 100 } = options;

  return (req: Request, _res: Response, next: NextFunction): void => {
    let page = Number.parseInt(req.query.page as string) || 1;
    let perPage = Number.parseInt(req.query.perPage as string) || 20;

    if (page < 1) page = 1;
    if (perPage < 1) perPage = 1;
    if (perPage > maxPerPage) perPage = maxPerPage;

    req.query.page = String(page);
    req.query.perPage = String(perPage);

    next();
  };
};
