import { Router, Request, Response } from 'express';
import { buildOpenApiDocument } from '../docs/openapi.document.js';

const router = Router();

// Built once: the document only depends on the zod schemas compiled into this image.
const document = buildOpenApiDocument();

// Unauthenticated, JSON only (no interactive UI): consumed by DAST (ZAP) and API clients.
router.get('/openapi.json', (_req: Request, res: Response) => {
  res.json(document);
});

export default router;
