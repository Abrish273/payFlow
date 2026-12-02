import fs from 'node:fs/promises';
import path from 'node:path';
import YAML from 'yaml';
import { NotFoundError } from '../../shared/errors';
import type { Router } from './router';
import { sendJson } from './router';

const ALLOWED_SWAGGER_ASSETS = new Set([
  'swagger-ui.css',
  'swagger-ui-bundle.js',
  'swagger-ui-standalone-preset.js',
  'favicon-32x32.png',
  'favicon-16x16.png'
]);

const SWAGGER_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PayFlow API Documentation (v1.0.0)</title>
  <link rel="icon" type="image/png" sizes="32x32" href="/docs/assets/favicon-32x32.png" />
  <link rel="icon" type="image/png" sizes="16x16" href="/docs/assets/favicon-16x16.png" />
  <link rel="stylesheet" href="/docs/assets/swagger-ui.css" />
  <style>
    body { margin: 0; background: #fafafa; }
    .swagger-ui .topbar { background-color: #0f172a; padding: 10px 0; }
    .swagger-ui .topbar .download-url-wrapper .select-label select { border-color: #334155; }
    .swagger-ui .info .title { color: #0f172a; }
  </style>
</head>
<body>
  <div id="swagger-ui"></div>
  <script src="/docs/assets/swagger-ui-bundle.js"></script>
  <script src="/docs/assets/swagger-ui-standalone-preset.js"></script>
  <script>
    window.onload = function () {
      window.ui = SwaggerUIBundle({
        url: '/openapi.json',
        dom_id: '#swagger-ui',
        deepLinking: true,
        displayRequestDuration: true,
        docExpansion: 'list',
        filter: true,
        persistAuthorization: true,
        tryItOutEnabled: true,
        defaultModelsExpandDepth: 1,
        defaultModelExpandDepth: 2,
        presets: [SwaggerUIBundle.presets.apis, SwaggerUIStandalonePreset],
        layout: 'StandaloneLayout'
      });
    };
  </script>
</body>
</html>
`;

function contentTypeForAsset(filename: string): string {
  if (filename.endsWith('.css')) return 'text/css; charset=utf-8';
  if (filename.endsWith('.js')) return 'application/javascript; charset=utf-8';
  if (filename.endsWith('.png')) return 'image/png';
  return 'application/octet-stream';
}

/**
 * Loads the OpenAPI YAML file and registers /openapi.json and /docs Swagger UI routes.
 */
export async function registerDocsRoutes(
  router: Router,
  openApiYamlPath: string
): Promise<void> {
  const rawYaml = await fs.readFile(openApiYamlPath, 'utf8');
  const openApiSpec = YAML.parse(rawYaml) as Record<string, unknown>;
  const swaggerAssetDir = path.dirname(
    require.resolve('swagger-ui-dist/package.json')
  );

  router.get('/openapi.json', (ctx) => {
    sendJson(ctx.res, 200, openApiSpec);
  });

  router.get('/docs', (ctx) => {
    ctx.res.statusCode = 200;
    ctx.res.setHeader('Content-Type', 'text/html; charset=utf-8');
    ctx.res.setHeader('Content-Length', Buffer.byteLength(SWAGGER_HTML));
    ctx.res.end(SWAGGER_HTML);
  });

  router.get('/docs/assets/:file', async (ctx) => {
    const file = ctx.params.file ?? '';
    if (!ALLOWED_SWAGGER_ASSETS.has(file)) {
      throw new NotFoundError('Documentation asset not found');
    }

    const assetPath = path.join(swaggerAssetDir, file);
    const content = await fs.readFile(assetPath);
    ctx.res.statusCode = 200;
    ctx.res.setHeader('Content-Type', contentTypeForAsset(file));
    ctx.res.setHeader('Content-Length', content.length);
    ctx.res.end(content);
  });
}
