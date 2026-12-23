import { BadRequestException } from '@nestjs/common';

export const MAX_FILTER_LENGTH = 500;
const MAX_COMPARISONS = 20;
const MAX_DEPTH = 10;

interface FilterField {
  type: 'string' | 'number';
  /** Payload locations, tried in order. The first one present is used. */
  paths: string[][];
}

/** The only fields an expression can reference. */
const FILTER_FIELDS: ReadonlyMap<string, FilterField> = new Map<
  string,
  FilterField
>([
  ['event', { type: 'string', paths: [['event']] }],
  ['status', { type: 'string', paths: [['data', 'status']] }],
  [
    'currency',
    {
      type: 'string',
      paths: [
        ['data', 'currency'],
        ['data', 'payment', 'currency'],
      ],
    },
  ],
  [
    'amount',
    {
      type: 'number',
      paths: [
        ['data', 'amount'],
        ['data', 'refund', 'amount'],
        ['data', 'total'],
        ['data', 'disputedAmount'],
      ],
    },
  ],
  ['reason', { type: 'string', paths: [['data', 'reason']] }],
  ['reference', { type: 'string', paths: [['data', 'reference']] }],
]);

export const FILTER_FIELD_NAMES = [...FILTER_FIELDS.keys()];

type Operator = '=' | '!=' | '>' | '>=' | '<' | '<=';

interface FilterGroup {
  kind: 'and' | 'or';
  left: FilterNode;
  right: FilterNode;
}

interface FilterComparison {
  kind: 'comparison';
  field: string;
  operator: Operator;
  value: string | number;
}

export type FilterNode = FilterGroup | FilterComparison;

interface Token {
  type: 'word' | 'string' | 'number' | 'operator' | 'paren' | 'end';
  text: string;
  position: number;
}

function fail(message: string): never {
  throw new BadRequestException(`Invalid filter: ${message}`);
}

const TOKEN =
  /\s*(?:(?<word>[A-Za-z_][A-Za-z0-9_.]*)|(?<number>-?\d+(?:\.\d+)?)(?![\w.])|(?<string>"[^"]*"|'[^']*')|(?<operator>>=|<=|!=|=|>|<)|(?<paren>[()]))/y;

function tokenize(expression: string): Token[] {
  const tokens: Token[] = [];
  const end = expression.trimEnd().length;
  let index = 0;
  while (index < end) {
    TOKEN.lastIndex = index;
    const match = TOKEN.exec(expression);
    if (!match?.groups) fail(`unexpected input at position ${index + 1}`);
    const [type, text] = Object.entries(match.groups).find(
      ([, value]) => value !== undefined,
    ) as [Token['type'], string];
    index = TOKEN.lastIndex;
    tokens.push({ type, text, position: index - text.length + 1 });
  }
  tokens.push({ type: 'end', text: 'end of filter', position: end + 1 });
  return tokens;
}

/**
 * Parses an expression such as `amount > 1000 AND currency = "USD"`.
 * AND binds tighter than OR; parentheses group. Throws a 400 when invalid.
 */
export function parseFilter(expression: string): FilterNode {
  if (expression.length > MAX_FILTER_LENGTH) {
    fail(`must be at most ${MAX_FILTER_LENGTH} characters`);
  }
  const tokens = tokenize(expression);
  let cursor = 0;
  let comparisons = 0;

  const isKeyword = (keyword: string) =>
    tokens[cursor].type === 'word' &&
    tokens[cursor].text.toUpperCase() === keyword;

  const parseOr = (depth: number): FilterNode => {
    let left = parseAnd(depth);
    while (isKeyword('OR')) {
      cursor += 1;
      left = { kind: 'or', left, right: parseAnd(depth) };
    }
    return left;
  };

  const parseAnd = (depth: number): FilterNode => {
    let left = parsePrimary(depth);
    while (isKeyword('AND')) {
      cursor += 1;
      left = { kind: 'and', left, right: parsePrimary(depth) };
    }
    return left;
  };

  const parsePrimary = (depth: number): FilterNode => {
    const token = tokens[cursor];
    if (token.type === 'paren' && token.text === '(') {
      if (depth >= MAX_DEPTH) fail(`nested deeper than ${MAX_DEPTH} levels`);
      cursor += 1;
      const inner = parseOr(depth + 1);
      if (tokens[cursor].text !== ')' || tokens[cursor].type !== 'paren') {
        fail(`expected ")" at position ${tokens[cursor].position}`);
      }
      cursor += 1;
      return inner;
    }
    return parseComparison();
  };

  const parseComparison = (): FilterNode => {
    const name = tokens[cursor++];
    if (name.type !== 'word') {
      fail(`expected a field name at position ${name.position}`);
    }
    const field = FILTER_FIELDS.get(name.text);
    if (!field) {
      fail(
        `unknown field "${name.text}"; use one of ${FILTER_FIELD_NAMES.join(', ')}`,
      );
    }
    const operator = tokens[cursor];
    if (operator.type !== 'operator') {
      fail(`expected a comparison operator at position ${operator.position}`);
    }
    if (field.type === 'string' && !['=', '!='].includes(operator.text)) {
      fail(`"${name.text}" is text and only supports = and !=`);
    }
    cursor += 1;
    const value = tokens[cursor];
    if (value.type !== field.type) {
      fail(
        `expected a ${field.type === 'string' ? 'quoted string' : 'number'} at position ${value.position}`,
      );
    }
    cursor += 1;
    comparisons += 1;
    if (comparisons > MAX_COMPARISONS) {
      fail(`at most ${MAX_COMPARISONS} comparisons are allowed`);
    }
    return {
      kind: 'comparison',
      field: name.text,
      operator: operator.text as Operator,
      value:
        field.type === 'number' ? Number(value.text) : value.text.slice(1, -1),
    };
  };

  const root = parseOr(0);
  if (tokens[cursor].type !== 'end') {
    fail(`expected AND, OR or the end at position ${tokens[cursor].position}`);
  }
  return root;
}

function readPath(payload: unknown, path: string[]): unknown {
  let value = payload;
  for (const key of path) {
    if (
      value === null ||
      typeof value !== 'object' ||
      !Object.hasOwn(value, key)
    ) {
      return undefined;
    }
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

/** Evaluates a filter against a webhook payload. A field the event lacks never matches. */
export function matchesFilter(node: FilterNode, payload: unknown): boolean {
  if (node.kind === 'comparison') return matchesComparison(node, payload);
  const left = matchesFilter(node.left, payload);
  return node.kind === 'and'
    ? left && matchesFilter(node.right, payload)
    : left || matchesFilter(node.right, payload);
}

function matchesComparison(node: FilterComparison, payload: unknown): boolean {
  const field = FILTER_FIELDS.get(node.field)!;
  const raw = field.paths
    .map((path) => readPath(payload, path))
    .find((value) => value !== undefined && value !== null);
  if (typeof raw !== 'string' && typeof raw !== 'number') return false;
  if (field.type === 'string') {
    return (String(raw) === node.value) === (node.operator === '=');
  }

  // Amounts are often serialized as decimal strings.
  const actual = raw === '' ? NaN : Number(raw);
  if (!Number.isFinite(actual)) return false;
  const expected = node.value as number;
  switch (node.operator) {
    case '=':
      return actual === expected;
    case '!=':
      return actual !== expected;
    case '>':
      return actual > expected;
    case '>=':
      return actual >= expected;
    case '<':
      return actual < expected;
    case '<=':
      return actual <= expected;
  }
}
