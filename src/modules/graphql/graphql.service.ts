import { HttpException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  DocumentNode,
  execute,
  ExecutionResult,
  getOperationAST,
  getVariableValues,
  GraphQLError,
  GraphQLFormattedError,
  NoSchemaIntrospectionCustomRule,
  parse,
  specifiedRules,
  validate,
} from 'graphql';
import { GraphqlDataService } from './graphql-data.service';
import { createGraphqlSchema, GraphqlContext } from './graphql-schema';
import { assertWithinLimits, measureQuery, QueryCost } from './query-limits';

export const DEFAULT_MAX_DEPTH = 8;
export const DEFAULT_MAX_COMPLEXITY = 5000;
const MAX_TOKENS = 2000;

export interface GraphqlResponse {
  /** 400 when the request could not be executed at all, otherwise 200. */
  statusCode: 200 | 400;
  body: { data?: ExecutionResult['data']; errors?: GraphQLFormattedError[] };
}

@Injectable()
export class GraphqlService {
  private readonly logger = new Logger(GraphqlService.name);
  private readonly schema = createGraphqlSchema();
  private readonly limits: QueryCost;
  private readonly introspection: boolean;

  constructor(
    private readonly data: GraphqlDataService,
    config: ConfigService,
  ) {
    this.limits = {
      depth: positiveInt(config.get('GRAPHQL_MAX_DEPTH'), DEFAULT_MAX_DEPTH),
      complexity: positiveInt(
        config.get('GRAPHQL_MAX_COMPLEXITY'),
        DEFAULT_MAX_COMPLEXITY,
      ),
    };
    const introspection = config.get<string>('GRAPHQL_INTROSPECTION');
    this.introspection = introspection
      ? introspection === 'true'
      : config.get<string>('NODE_ENV') !== 'production';
  }

  async run(
    caller: { merchantId: string; scopes: string[] | null },
    request: {
      query: string;
      variables?: Record<string, unknown> | null;
      operationName?: string | null;
    },
  ): Promise<GraphqlResponse> {
    let document: DocumentNode;
    try {
      document = parse(request.query, { maxTokens: MAX_TOKENS });
    } catch (error) {
      return this.reject([error as GraphQLError]);
    }

    const invalid = validate(
      this.schema,
      document,
      this.introspection
        ? specifiedRules
        : [...specifiedRules, NoSchemaIntrospectionCustomRule],
      // Suggestions would leak field names while introspection is off.
      { maxErrors: 10, hideSuggestions: !this.introspection },
    );
    if (invalid.length > 0) return this.reject(invalid);

    const operation = getOperationAST(document, request.operationName);
    if (!operation) {
      return this.reject([
        new GraphQLError(
          request.operationName
            ? `Unknown operation: ${request.operationName}`
            : 'operationName is required when the document has several operations',
        ),
      ]);
    }

    const variables = getVariableValues(
      this.schema,
      operation.variableDefinitions ?? [],
      request.variables ?? {},
      { maxErrors: 10 },
    );
    if (variables.errors) return this.reject(variables.errors);

    try {
      assertWithinLimits(
        measureQuery(this.schema, document, operation, variables.coerced),
        this.limits,
      );
    } catch (error) {
      if (error instanceof GraphQLError) return this.reject([error]);
      throw error;
    }

    const contextValue: GraphqlContext = {
      ...caller,
      data: this.data,
      loaders: this.data.createLoaders(caller.merchantId),
    };
    const result = await execute({
      schema: this.schema,
      document,
      operationName: request.operationName,
      variableValues: request.variables,
      contextValue,
    });
    return {
      statusCode: 200,
      body: {
        ...(result.errors
          ? { errors: result.errors.map((error) => this.format(error)) }
          : {}),
        data: result.data,
      },
    };
  }

  private reject(errors: readonly GraphQLError[]): GraphqlResponse {
    return {
      statusCode: 400,
      body: { errors: errors.map((error) => this.format(error)) },
    };
  }

  /** Hides messages of unexpected errors, which may contain SQL. */
  private format(error: GraphQLError): GraphQLFormattedError {
    const cause = error.originalError;
    if (
      !cause ||
      cause instanceof GraphQLError ||
      cause instanceof HttpException
    ) {
      return error.toJSON();
    }
    this.logger.error(
      `GraphQL resolver failed at ${error.path?.join('.')}`,
      cause.stack,
    );
    return {
      message: 'Internal server error',
      locations: error.locations,
      path: error.path,
      extensions: { code: 'INTERNAL_SERVER_ERROR' },
    };
  }
}

function positiveInt(value: unknown, fallback: number): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}
