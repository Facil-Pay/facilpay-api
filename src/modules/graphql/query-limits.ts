import {
  DocumentNode,
  FieldNode,
  FragmentDefinitionNode,
  getArgumentValues,
  getNamedType,
  GraphQLError,
  GraphQLObjectType,
  GraphQLSchema,
  isObjectType,
  Kind,
  OperationDefinitionNode,
  SelectionSetNode,
} from 'graphql';

export interface QueryCost {
  depth: number;
  complexity: number;
}

/** Upper bound of objects a field returns; multiplies the cost of its children. */
export type MaxItems = (args: Record<string, unknown>) => number;

/**
 * Measures an operation before it runs. Every field costs 1, and the cost of a
 * list's children is multiplied by the number of objects it may return.
 *
 * The document must already be valid: validation rejects fragment cycles.
 * Costs are memoised per fragment, so fragments that spread each other
 * repeatedly cannot make this check itself expensive.
 */
export function measureQuery(
  schema: GraphQLSchema,
  document: DocumentNode,
  operation: OperationDefinitionNode,
  variables: Record<string, unknown>,
): QueryCost {
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }
  const fragmentCosts = new Map<string, QueryCost>();

  const measureFragment = (name: string): QueryCost => {
    const known = fragmentCosts.get(name);
    if (known) return known;
    const fragment = fragments.get(name)!;
    const type = schema.getType(
      fragment.typeCondition.name.value,
    ) as GraphQLObjectType;
    const cost = measureSelection(fragment.selectionSet, type);
    fragmentCosts.set(name, cost);
    return cost;
  };

  const measureField = (
    node: FieldNode,
    parent: GraphQLObjectType,
  ): QueryCost => {
    const field = parent.getFields()[node.name.value];
    // Introspection fields are controlled by their own validation rules.
    if (!field) return { depth: 0, complexity: 0 };
    const type = getNamedType(field.type);
    if (!node.selectionSet || !isObjectType(type))
      return { depth: 1, complexity: 1 };
    const children = measureSelection(node.selectionSet, type);
    const maxItems = field.extensions.maxItems as MaxItems | undefined;
    const items = maxItems?.(getArgumentValues(field, node, variables)) ?? 1;
    return {
      depth: 1 + children.depth,
      complexity: 1 + Math.max(1, items) * children.complexity,
    };
  };

  const measureSelection = (
    set: SelectionSetNode,
    parent: GraphQLObjectType,
  ): QueryCost => {
    const total: QueryCost = { depth: 0, complexity: 0 };
    for (const selection of set.selections) {
      const cost =
        selection.kind === Kind.FIELD
          ? measureField(selection, parent)
          : selection.kind === Kind.FRAGMENT_SPREAD
            ? measureFragment(selection.name.value)
            : measureSelection(selection.selectionSet, parent);
      total.depth = Math.max(total.depth, cost.depth);
      total.complexity += cost.complexity;
    }
    return total;
  };

  return measureSelection(operation.selectionSet, schema.getQueryType()!);
}

export function assertWithinLimits(cost: QueryCost, limits: QueryCost): void {
  if (cost.depth > limits.depth) {
    throw new GraphQLError(
      `Query depth ${cost.depth} exceeds the limit of ${limits.depth}`,
      {
        extensions: { code: 'QUERY_TOO_DEEP' },
      },
    );
  }
  if (cost.complexity > limits.complexity) {
    throw new GraphQLError(
      `Query complexity ${cost.complexity} exceeds the limit of ${limits.complexity}; request fewer fields or lower limit`,
      { extensions: { code: 'QUERY_TOO_COMPLEX' } },
    );
  }
}
