import fs from 'node:fs/promises';
import path from 'node:path';
import swaggerUiDist from 'swagger-ui-dist';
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
  <title>PayFlow API Documentation</title>
  <link rel="stylesheet" href="/docs/assets/swagger-ui.css" />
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
  const swaggerAssetDir = swaggerUiDist.getAbsolutePath();

  router.get('/openapi.json', async (ctx) => {
    sendJson(ctx.res, 200, openApiSpec);
  });

  router.get('/docs', async (ctx) => {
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
