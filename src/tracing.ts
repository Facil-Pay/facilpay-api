export function initializeTracing() {
  try {
    const endpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    if (!endpoint) return;
    // Optional dependency; skip if not installed.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { NodeSDK } = require('@opentelemetry/sdk-node');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');

    const sdk = new NodeSDK({
      instrumentations: [getNodeAutoInstrumentations()],
      traceExporter: new OTLPTraceExporter({ url: endpoint }),
    });
    sdk.start();
    process.on('SIGTERM', () => {
      sdk.shutdown().then(() => console.log('Tracing terminated')).catch((err) => console.log('Failed to terminate tracing', err)).finally(() => process.exit(0));
    });
  } catch {
    // tracing dependencies not available; skip
  }
}

export function getTraceId(): string | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { trace } = require('@opentelemetry/api');
    const span = trace.getActiveSpan();
    if (!span) return undefined;
    const spanContext = span.spanContext();
    return spanContext ? spanContext.traceId : undefined;
  } catch {
    return undefined;
  }
}

export function runWithTrace<T>(name: string, fn: () => T): T {
  try {
    return fn();
  } catch (error) {
    throw error;
  }
}