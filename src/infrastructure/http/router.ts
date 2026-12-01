import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from 'node:http';
import { MethodNotAllowedError, NotFoundError } from '../../shared/errors';
import type { Logger } from '../logging/logger';
import { parseJsonBody } from './body-parser';
import type { RouteValidationSchemas } from './validation';
import { validateWithJoi } from './validation';

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface AuthContext {
  readonly type: 'merchant' | 'admin';
  readonly subjectId: string;
  readonly merchantId?: string;
  readonly scopes: readonly string[];
}

export interface RequestContext {
  readonly req: IncomingMessage;
  readonly res: ServerResponse;
  readonly requestId: string;
  readonly method: HttpMethod;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  params: Record<string, string>;
  query: Record<string, string | string[]>;
  body: unknown;
  readonly logger: Logger;
  auth?: AuthContext;
}

export type Middleware = (
  ctx: RequestContext,
  next: () => Promise<void>
) => Promise<void>;

export type RouteHandler = (ctx: RequestContext) => Promise<void> | void;

export interface RouteDefinition {
  readonly method: HttpMethod;
  readonly path: string;
  readonly schemas?: RouteValidationSchemas;
  readonly middlewares?: readonly Middleware[];
  readonly handler: RouteHandler;
}

interface CompiledRoute {
  readonly definition: RouteDefinition;
  readonly segments: readonly string[];
}

/**
 * Writes a JSON response with explicit Content-Type and status code.
 */
export function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  if (res.writableEnded) {
    return;
  }
  const body = JSON.stringify(payload);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

/**
 * Lightweight native HTTP router with parameter matching, middleware pipeline, and Joi validation.
 */
export class Router {
  private readonly routes: CompiledRoute[] = [];
  private readonly globalMiddlewares: Middleware[] = [];

  public use(middleware: Middleware): this {
    this.globalMiddlewares.push(middleware);
    return this;
  }

  public add(definition: RouteDefinition): this {
    const normalized = definition.path === '/' ? '/' : definition.path.replace(/\/+$/, '');
    const segments = normalized === '/' ? [] : normalized.slice(1).split('/');
    this.routes.push({ definition, segments });
    return this;
  }

  public get(
    path: string,
    handler: RouteHandler,
    options?: Omit<RouteDefinition, 'method' | 'path' | 'handler'>
  ): this {
    return this.add({ method: 'GET', path, handler, ...options });
  }

  public post(
    path: string,
    handler: RouteHandler,
    options?: Omit<RouteDefinition, 'method' | 'path' | 'handler'>
  ): this {
    return this.add({ method: 'POST', path, handler, ...options });
  }

  public put(
    path: string,
    handler: RouteHandler,
    options?: Omit<RouteDefinition, 'method' | 'path' | 'handler'>
  ): this {
    return this.add({ method: 'PUT', path, handler, ...options });
  }

  public patch(
    path: string,
    handler: RouteHandler,
    options?: Omit<RouteDefinition, 'method' | 'path' | 'handler'>
  ): this {
    return this.add({ method: 'PATCH', path, handler, ...options });
  }

  public delete(
    path: string,
    handler: RouteHandler,
    options?: Omit<RouteDefinition, 'method' | 'path' | 'handler'>
  ): this {
    return this.add({ method: 'DELETE', path, handler, ...options });
  }

  public async dispatch(
    ctx: RequestContext,
    bodyLimitBytes: number
  ): Promise<void> {
    const normalizedPath = ctx.path === '/' ? '/' : ctx.path.replace(/\/+$/, '');
    const pathSegments = normalizedPath === '/' ? [] : normalizedPath.slice(1).split('/');

    const allowedMethods: HttpMethod[] = [];
    let matchedRoute: CompiledRoute | undefined;
    let matchedParams: Record<string, string> = {};

    for (const route of this.routes) {
      const params = matchSegments(route.segments, pathSegments);
      if (params === null) {
        continue;
      }

      allowedMethods.push(route.definition.method);
      if (route.definition.method === ctx.method) {
        matchedRoute = route;
        matchedParams = params;
        break;
      }
    }

    if (!matchedRoute) {
      if (allowedMethods.length > 0) {
        ctx.res.setHeader('Allow', Array.from(new Set(allowedMethods)).join(', '));
        throw new MethodNotAllowedError(
          `Method ${ctx.method} is not allowed on ${ctx.path}`
        );
      }
      throw new NotFoundError(`Route ${ctx.method} ${ctx.path} not found`);
    }

    ctx.params = matchedParams;
    ctx.body = await parseJsonBody(ctx.req, bodyLimitBytes);

    const schemas = matchedRoute.definition.schemas;
    if (schemas) {
      if (schemas.headers) {
        validateWithJoi(schemas.headers, ctx.headers, 'headers');
      }
      if (schemas.params) {
        ctx.params = validateWithJoi<Record<string, string>>(
          schemas.params,
          ctx.params,
          'params'
        );
      }
      if (schemas.query) {
        ctx.query = validateWithJoi<Record<string, string | string[]>>(
          schemas.query,
          ctx.query,
          'query'
        );
      }
      if (schemas.body) {
        ctx.body = validateWithJoi<unknown>(schemas.body, ctx.body, 'body');
      }
    }

    const chain: Middleware[] = [
      ...this.globalMiddlewares,
      ...(matchedRoute.definition.middlewares ?? [])
    ];

    let index = -1;
    const execute = async (i: number): Promise<void> => {
      if (i <= index) {
        throw new Error('next() called multiple times');
      }
      index = i;
      if (i < chain.length) {
        const mw = chain[i];
        if (mw) {
          await mw(ctx, () => execute(i + 1));
        }
      } else {
        await matchedRoute.definition.handler(ctx);
      }
    };

    await execute(0);
  }
}

function matchSegments(
  routeSegments: readonly string[],
  pathSegments: readonly string[]
): Record<string, string> | null {
  if (routeSegments.length !== pathSegments.length) {
    return null;
  }

  const params: Record<string, string> = {};
  for (let i = 0; i < routeSegments.length; i += 1) {
    const routeSeg = routeSegments[i];
    const pathSeg = pathSegments[i];
    if (routeSeg === undefined || pathSeg === undefined) {
      return null;
    }

    if (routeSeg.startsWith(':')) {
      const paramName = routeSeg.slice(1);
      params[paramName] = decodeURIComponent(pathSeg);
    } else if (routeSeg !== pathSeg) {
      return null;
    }
  }

  return params;
}
