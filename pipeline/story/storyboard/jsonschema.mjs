/**
 * A small JSON Schema (draft 2020-12) validator for the storyboard schema, with
 * no dependencies. It supports the keywords the schema uses: type, const, enum,
 * required, properties, additionalProperties, items, minItems, maxItems,
 * minLength, pattern, minimum, maximum, exclusiveMinimum, oneOf, anyOf and
 * local $ref (#/$defs/...). Unknown keywords are ignored, as the spec allows.
 *
 *   validate(schema, value) -> [{ path: '/scenes/0/id', message }]
 */
const typeOf = (v) =>
  v === null
    ? 'null'
    : Array.isArray(v)
      ? 'array'
      : Number.isInteger(v)
        ? 'integer'
        : typeof v === 'number'
          ? 'number'
          : typeof v;

const typeOk = (v, t) => {
  const actual = typeOf(v);
  return t === actual || (t === 'number' && actual === 'integer');
};

function resolve(root, ref) {
  if (!ref.startsWith('#/')) throw new Error(`only local $ref is supported: ${ref}`);
  return ref
    .slice(2)
    .split('/')
    .reduce((node, key) => node?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], root);
}

export function validate(schema, value) {
  const errors = [];
  check(schema, schema, value, '', errors);
  return errors;
}

function check(root, s, v, path, errors) {
  if (s === true || s === undefined) return;
  if (s === false) return void errors.push({ path, message: 'not allowed' });
  if (s.$ref) return check(root, resolve(root, s.$ref), v, path, errors);
  const err = (message) => errors.push({ path: path || '/', message });

  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    if (!types.some((t) => typeOk(v, t)))
      return err(`expected ${types.join(' or ')}, got ${typeOf(v)}`);
  }
  if ('const' in s && JSON.stringify(v) !== JSON.stringify(s.const))
    err(`must be ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.some((e) => JSON.stringify(e) === JSON.stringify(v)))
    err(
      `must be one of ${s.enum.map((e) => JSON.stringify(e)).join(', ')}; got ${JSON.stringify(v)}`,
    );

  if (typeof v === 'string') {
    if (s.minLength !== undefined && v.length < s.minLength) err(`shorter than ${s.minLength}`);
    if (s.pattern && !new RegExp(s.pattern, 'u').test(v))
      err(`${JSON.stringify(v)} does not match ${s.pattern}`);
  }
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) err(`must be >= ${s.minimum}`);
    if (s.maximum !== undefined && v > s.maximum) err(`must be <= ${s.maximum}`);
    if (s.exclusiveMinimum !== undefined && v <= s.exclusiveMinimum)
      err(`must be > ${s.exclusiveMinimum}`);
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems)
      err(`needs at least ${s.minItems} item(s)`);
    if (s.maxItems !== undefined && v.length > s.maxItems)
      err(`allows at most ${s.maxItems} item(s)`);
    if (s.items) v.forEach((x, i) => check(root, s.items, x, `${path}/${i}`, errors));
  }
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    for (const k of s.required ?? []) if (!(k in v)) err(`missing required "${k}"`);
    const props = s.properties ?? {};
    for (const [k, x] of Object.entries(v)) {
      if (k in props) check(root, props[k], x, `${path}/${k}`, errors);
      else if (s.additionalProperties === false)
        errors.push({ path: `${path}/${k}`, message: 'unknown property' });
      else if (typeof s.additionalProperties === 'object')
        check(root, s.additionalProperties, x, `${path}/${k}`, errors);
    }
  }
  for (const key of ['oneOf', 'anyOf']) {
    if (!s[key]) continue;
    const passing = s[key].filter((sub) => {
      const e = [];
      check(root, sub, v, path, e);
      return e.length === 0;
    }).length;
    if (key === 'oneOf' && passing !== 1)
      err(passing ? 'matches more than one allowed shape' : 'matches none of the allowed shapes');
    if (key === 'anyOf' && passing === 0) err('matches none of the allowed shapes');
  }
}
