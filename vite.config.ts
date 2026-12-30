import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv, type Plugin } from 'vite';

function localApiPlugin(): Plugin {
  return {
    name: 'break-my-code-local-api',
    configureServer(server) {
      const env = loadEnv('development', process.cwd(), '');
      for (const [k, v] of Object.entries(env)) {
        if (!(k in process.env)) {
          process.env[k] = v;
        }
      }

      server.middlewares.use(async (req, res, next) => {
        const urlPath = req.url?.split('?')[0];
        const routeMap: Record<string, string> = {
          '/api/extract': './api/extract.ts',
          '/api/coach': './api/coach.ts',
          '/api/plan-tests': './api/plan-tests.ts',
          '/api/judge0': './api/judge0.ts',
        };
        const moduleRelPath = urlPath ? routeMap[urlPath] : undefined;
        if (!moduleRelPath) {
          next();
          return;
        }

        try {
          const MAX_DEV_BODY_BYTES = 3 * 1024 * 1024 + 65536;
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          for await (const chunk of req) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > MAX_DEV_BODY_BYTES) {
              res.statusCode = 413;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: 'Request payload is too large.' }));
              return;
            }
            chunks.push(buf);
          }
          const rawBody = Buffer.concat(chunks).toString('utf8');

          const mod = await server.ssrLoadModule(
            path.resolve(process.cwd(), moduleRelPath)
          );
          const handler = mod.default as (
            apiReq: {
              method?: string;
              headers: Record<string, string | string[] | undefined>;
              body?: unknown;
            },
            apiRes: {
              status: (code: number) => unknown;
              json: (data: unknown) => void;
            }
          ) => Promise<void>;

          const apiRes = {
            status(code: number) {
              res.statusCode = code;
              return apiRes;
            },
            json(data: unknown) {
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify(data));
            },
          };

          await handler(
            {
              method: req.method,
              headers: req.headers,
              body: rawBody || undefined,
            },
            apiRes
          );
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : 'Local API route failure',
            })
          );
        }
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), localApiPlugin()],
});
