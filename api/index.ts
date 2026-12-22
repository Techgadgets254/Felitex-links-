import type { Request, Response } from 'express';
import type { Express } from 'express';
import { createServer } from '../server.ts';

// A single Vercel function receives rewritten /api/* requests. Restore the
// original Express path from __api_path before handing the request to Express.
let appPromise: Promise<Express> | undefined;

function getApp(): Promise<Express> {
  if (!appPromise) {
    appPromise = createServer().catch((error) => {
      appPromise = undefined;
      throw error;
    });
  }
  return appPromise;
}

export default async function handler(req: Request, res: Response) {
  try {
    const incoming = new URL(req.url || '/', 'http://vercel.local');
    const originalPath = incoming.searchParams.get('__api_path');

    if (originalPath) {
      const query = new URLSearchParams(incoming.searchParams);
      query.delete('__api_path');
      req.url = `${originalPath}${query.size ? `?${query.toString()}` : ''}`;
    }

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
