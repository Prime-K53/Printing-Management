import 'dotenv/config';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express from 'express';
import { loadServerConfig, validateProductionConfig } from './config.ts';

function resolveListenPort(fallbackPort: number): number {
  const idx = process.argv.findIndex(arg => arg === '--port' || arg === '-p');
  if (idx >= 0 && process.argv[idx + 1]) {
    const parsed = Number.parseInt(process.argv[idx + 1], 10);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return fallbackPort;
}

async function startServer() {
  const config = loadServerConfig();
  const validation = validateProductionConfig(config);
  for (const w of validation.warnings) {
    console.warn(`[config][warning] ${w}`);
  }
  if (!validation.ok) {
    for (const e of validation.errors) {
      console.error(`[config][fatal] ${e}`);
    }
    throw new Error(`Invalid production configuration (${validation.errors.length} error(s)).`);
  }
  const port = resolveListenPort(config.port);

  const rootApp = express();
  rootApp.disable('x-powered-by');
  const server = http.createServer(rootApp);
  const disableHmr = process.env.DISABLE_HMR === 'true';

  const state: {
    app: express.Express | null;
    initError: unknown;
    resources: {
      app: express.Express;
      db: { close(): Promise<void> };
      schedulerHandle: { stop(): void };
      vite: { close(): Promise<void>; middlewares: any } | null;
    } | null;
  } = {
    app: null,
    initError: null,
    resources: null,
  };

  const initPromise = (async () => {
    const [
      viteMod,
      { createServerDatabase },
      { createApiExpressApp },
      { startScheduler },
    ] = await Promise.all([
      !config.isProduction ? import('vite') : Promise.resolve(null),
      import('./db.ts'),
      import('./app.ts'),
      import('./scheduler.ts'),
    ]);

    const [db, vite] = await Promise.all([
      createServerDatabase(config, {
        inMemory: false,
        // Demo/seed data must never be created in production.
        seedDemo: !config.isProduction,
      }),
      viteMod
        ? viteMod.createServer({
            plugins: disableHmr
              ? [
                  {
                    name: 'disable-vite-client-ws-when-hmr-off',
                    enforce: 'post' as const,
                    transform(code, id) {
                      if (id.endsWith('/vite/dist/client/client.mjs')) {
                        return code.replace(
                          'transport.connect(createHMRHandler(handleMessage));',
                          '/* HMR disabled: skip WebSocket connect */'
                        );
                      }
                    },
                  },
                ]
              : [],
            server: {
              middlewareMode: true,
              ws: disableHmr ? false : { server },
              hmr: !disableHmr,
              ...(disableHmr ? { watch: null } : {}),
            },
            appType: 'spa',
          })
        : Promise.resolve(null),
    ]);

    const { bootstrapPlatformSuperAdmin } = await import('./services/subscriptionService.ts');
    const bootstrapResult = await db.withSystemDb(tx => bootstrapPlatformSuperAdmin(tx));
    if (bootstrapResult.bootstrapped) {
      console.log(`[subscription] Initial Platform Super Administrator bootstrapped (userId=${bootstrapResult.userId}).`);
    }

    const app = createApiExpressApp(db);
    const schedulerHandle = startScheduler(db);

    if (vite) {
      app.use(vite.middlewares);
    } else {
      const distDir = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        const indexFile = path.join(distDir, 'index.html');
        if (fs.existsSync(indexFile)) {
          res.sendFile(indexFile);
        } else {
          res.status(404).send('Production build missing. Run npm run build first.');
        }
      });
    }

    state.resources = { app, db, schedulerHandle, vite };
    state.app = app;
    return state.resources;
  })();

  initPromise.catch(err => {
    state.initError = err;
    console.error('Fatal server startup error:', err);
    process.exit(1);
  });

  rootApp.use(async (req, res, next) => {
    const readyApp = state.app;
    if (readyApp) {
      return readyApp(req, res, next);
    }
    if (state.initError) {
      return res.status(503).json({ error: 'Server failed to initialize' });
    }
    try {
      const initialized = await initPromise;
      return initialized.app(req, res, next);
    } catch {
      return res.status(503).json({ error: 'Server failed to initialize' });
    }
  });

  server.listen(port, '0.0.0.0', () => {
    console.log(
      `[Printing Management System] Full-stack server listening on http://0.0.0.0:${port} (${config.nodeEnv})`
    );
  });

  await initPromise;
  console.log(
    `[Printing Management System] Full-stack server ready at http://0.0.0.0:${port} (${config.nodeEnv})`
  );

  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const forceTimer = setTimeout(() => process.exit(0), 5000);
    forceTimer.unref?.();
    try {
      server.closeAllConnections?.();
      server.close();
      const res = state.resources || (await initPromise.catch(() => null));
      if (res) {
        res.schedulerHandle.stop();
        await res.db.close().catch(() => undefined);
        if (res.vite) {
          await res.vite.close().catch(() => undefined);
        }
      }
    } finally {
      clearTimeout(forceTimer);
      process.exit(0);
    }
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);

  // Surface fatal runtime errors instead of dying silently.
  process.on('unhandledRejection', reason => {
    console.error('[Fatal] Unhandled promise rejection:', reason);
    process.exit(1);
  });
  process.on('uncaughtException', err => {
    console.error('[Fatal] Uncaught exception:', err);
    process.exit(1);
  });
}

startServer().catch(err => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
