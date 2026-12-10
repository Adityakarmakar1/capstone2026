import { Router, type Request, type Response } from 'express';
import { isDBConnected } from '@siteiq/db';
import { checkQueueHealth } from './scans.js';

const router: Router = Router();

/**
 * GET /health — readiness, not just liveness: reports real MongoDB and
 * Redis (BullMQ) connectivity. 200 only when both are connected; a scan
 * cannot run without either, so anything else is 503 degraded.
 */
router.get('/', async (_req: Request, res: Response) => {
  const dbStatus = isDBConnected() ? 'connected' : 'disconnected';
  const queueStatus = await checkQueueHealth();
  const ok = dbStatus === 'connected' && queueStatus === 'connected';

  res.status(ok ? 200 : 503).json({
    status: ok ? 'ok' : 'degraded',
    db: dbStatus,
    queue: queueStatus,
    queueDriver: 'bullmq',
    scannerVersion: process.env.SCANNER_VERSION || '0.1.0',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

export default router;
