import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { Express } from 'express';
import { createServer } from '../server.ts';

// Reuse one initialized application per warm serverless instance.
// createServer performs startup validation, migrations and owner bootstrap
// before exposing any API routes.
let appPromise: Promise<Express> | undefined;

function getApp(): Promise<Express> {
  if (!appPromise) {
    appPromise = createServer().catch((error) => {
      // Permit a later invocation to retry after a transient cold-start failure.
      appPromise = undefined;
      throw error;
    });
  }
  return appPromise;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  try {
    const app = await getApp();
    return app(req, res);
  } catch (error) {
    console.error('[vercel] Application initialization failed:', error);
    if (!res.headersSent) {
      return res.status(503).json({
        error: 'Service temporarily unavailable. Application initialization failed.',
      });
    }
    return res.end();
  }
}
