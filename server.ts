import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { initDatabase } from './server/db.ts';
import { renderOAuthPopupCallbackHtml } from './server/googleAuth.ts';
import { createApiRouter } from './server/routes.ts';
import { startBackgroundScheduler } from './server/scheduler.ts';
import { initSupabaseServerClient } from './server/supabaseClient.ts';
import {
  buildContentSecurityPolicy,
  isCorsOriginAllowed,
  redactSensitiveForLog,
} from './server/security.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function startServer() {
  initDatabase();
  initSupabaseServerClient();
  startBackgroundScheduler();

  const app = express();
  app.set('trust proxy', true);
  app.disable('x-powered-by');

  // Security headers across all HTTP responses
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', buildContentSecurityPolicy(IS_PRODUCTION));
    if (IS_PRODUCTION || req.path.startsWith('/api')) {
      res.setHeader('X-Frame-Options', 'DENY');
    }
    next();
  });

  // Strict origin allowlist on API routes (never wildcard *)
  app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin) {
      const requestOrigin = `${req.protocol}://${req.get('host') || 'localhost:3000'}`;
      const allowed = isCorsOriginAllowed(origin, {
        appUrl: process.env.APP_URL,
        requestOrigin,
        isProduction: IS_PRODUCTION,
      });
      res.setHeader('Vary', 'Origin');
      if (!allowed) {
        return res.status(403).json({ error: 'Cross-origin API access denied.' });
      }
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    }
    if (req.method === 'OPTIONS') {
      return res.status(204).end();
    }
    return next();
  });

  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as express.Request & { rawBody?: Buffer }).rawBody = buf;
      },
    }),
  );

  app.use('/api', createApiRouter());

  app.get(['/auth/callback', '/auth/callback/'], (_req, res) => {
    res.setHeader(
      'Content-Security-Policy',
      buildContentSecurityPolicy(IS_PRODUCTION, "'sha256-Yk9unzrht0/xtuihuhkcW70HeatWg8PhqaesA/jIb+E='"),
    );
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.send(renderOAuthPopupCallbackHtml());
  });

  const httpServer = http.createServer(app);

  if (!IS_PRODUCTION) {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`DZN Africa Masterclass Platform running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', redactSensitiveForLog(err));
  process.exit(1);
});
