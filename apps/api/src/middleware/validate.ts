import type { Request, Response, NextFunction } from 'express';
import type { ZodSchema } from 'zod';

/**
 * Zod validation middleware factory.
 * Validates req.body against the provided schema (.strict() rejects unknown keys).
 * On failure returns the standard error envelope.
 */
export function validateBody(schema: ZodSchema) {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.body);
    if (!result.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request body validation failed',
          details: result.error.flatten().fieldErrors,
        },
      });
      return;
    }
    req.body = result.data;
    next();
  };
}

/**
 * Validate query parameters.
 */
export function validateQuery(schema: ZodSchema) {
  return (req: Request, res: Response, next: NextFunction) => {
    const result = schema.safeParse(req.query);
    if (!result.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Query parameter validation failed',
          details: result.error.flatten().fieldErrors,
        },
      });
      return;
    }
    (req as any).validatedQuery = result.data;
    next();
  };
}

/**
 * Generic error handler — must be registered last.
 */
export function errorHandler(err: Error, req: Request, res: Response, _next: NextFunction) {
  const status = (err as any).status || 500;
  res.status(status).json({
    error: {
      code: (err as any).code || 'INTERNAL_ERROR',
      message:
        process.env.NODE_ENV === 'production' ? 'Internal server error' : err.message,
    },
  });
}

/**
 * 404 handler — registered after all routes.
 */
export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `Route ${req.method} ${req.path} not found`,
    },
  });
}
