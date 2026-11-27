import { Router, type Request, type Response } from 'express';
import { isDBConnected } from '@siteiq/db';

const router: Router = Router();

/**
 * GET /health
 * Returns API health, DB connectivity, queue driver, and scanner version.
 */
router.get('/', async (_req: Request, res: Response) => {
  const dbStatus = isDBConnected() ? 'connected' : 'disconnected';

  const health = {
    status: dbStatus === 'connected' ? 'ok' : 'degraded',
    db: dbStatus,
    queue: 'bullmq',
    scannerVersion: process.env.SCANNER_VERSION || '0.1.0',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  };

  const statusCode = health.status === 'ok' ? 200 : 503;
  res.status(statusCode).json(health);
});

export default router;
