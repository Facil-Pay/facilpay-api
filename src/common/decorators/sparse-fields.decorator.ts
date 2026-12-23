import { applyDecorators, SetMetadata } from '@nestjs/common';
import { ApiQuery } from '@nestjs/swagger';
import { getMetadataArgsStorage } from 'typeorm';

export const SPARSE_FIELDS_KEY = 'sparse_fields';

/**
 * Declares which paths `?fields=` accepts on a GET handler.
 *
 * Handlers without this decorator still support `?fields=`; their allowed list
 * is read from the response itself. Declaring it lets an unknown field be
 * rejected before the handler runs, and even when a page has no rows.
 *
 * Use `parent.*` for free-form objects such as metadata.
 */
export const SparseFields = (...allowed: string[]) =>
  applyDecorators(
    SetMetadata(SPARSE_FIELDS_KEY, [...new Set(allowed)]),
    ApiQuery({
      name: 'fields',
      required: false,
      type: String,
      description:
        'Comma-separated list of fields to return. Use dots for nested fields, ' +
        'for example `id,status,metadata.orderId`. On paginated endpoints the ' +
        'list applies to each item in `data`. Unknown fields return 400 with the allowed list.',
      example: allowed.slice(0, 3).join(','),
    }),
  );

/** Names of the columns an entity returns by default, optionally nested under `prefix`. */
export function entityFields(
  entity: abstract new (...args: any[]) => unknown,
  prefix = '',
): string[] {
  return getMetadataArgsStorage()
    .filterColumns(entity)
    .filter((column) => column.options.select !== false)
    .map((column) => `${prefix}${column.propertyName}`);
}
