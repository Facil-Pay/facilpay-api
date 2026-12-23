import { Injectable, NestMiddleware } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { MetricsService } from './metrics.service';

@Injectable()
export class HttpMetricsMiddleware implements NestMiddleware {
  constructor(private readonly metricsService: MetricsService) {}

  use(req: Request, res: Response, next: NextFunction) {
    const startTime = Date.now();

    // Skip metrics endpoint to avoid recursion
    if (req.path === '/metrics') {
      next();
      return;
    }

    // Intercept response to record metrics
    const originalSend = res.send;
    const metricsService = this.metricsService;
    const resolveRoute = () => this.resolveRoute(req);
    let recorded = false;
    res.send = function (this: Response, data?: any) {
      // res.send(object) re-enters send via res.json; record each request once.
      if (!recorded) {
        recorded = true;
        const duration = (Date.now() - startTime) / 1000;
        metricsService.recordHttpRequest(req.method, resolveRoute(), res.statusCode, duration);
      }
      return originalSend.call(this, data);
    } as Response['send'];

    next();
  }

  /**
   * Route label for a request. Prefers the matched route template
   * (e.g. `/v1/payments/:id`), which is only known once routing has run,
   * and falls back to normalising the raw path (e.g. for 404s).
   */
  resolveRoute(req: Request): string {
    const template = (req as Request & { route?: { path?: unknown } }).route?.path;
    if (typeof template === 'string' && template.length > 0) {
      return `${req.baseUrl ?? ''}${template}`;
    }
    return this.normalizeRoute(req.path);
  }

  normalizeRoute(path: string): string {
    // Replace UUIDs and numeric IDs with placeholders to avoid cardinality explosion
    return path
      .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:id')
      .replace(/\/\d+/g, '/:id')
      .replace(/\?.*/, ''); // Remove query params
  }
}
