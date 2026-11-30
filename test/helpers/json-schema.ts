/**
 * The JSON Schema (draft 2020-12) keywords the ERC-8523 schemas use, and nothing more: type, const, enum, required,
 * properties, additionalProperties, propertyNames, items, minItems, maxItems, uniqueItems, minProperties, minLength,
 * pattern, minimum, maximum, if/then/else. Enough to validate documents against the upstream schemas without a
 * schema library in the package; a keyword outside this list fails loudly so a newer schema is not half-checked.
 */
const KNOWN = new Set(["$schema", "$id", "title", "description", "type", "const", "enum", "required", "properties", "additionalProperties", "propertyNames", "items", "minItems", "maxItems", "uniqueItems", "minProperties", "minLength", "pattern", "minimum", "maximum", "if", "then", "else"]);

function typeOf(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  if (typeof v === "number") return Number.isInteger(v) ? "integer" : "number";
  return typeof v;
}

function typeMatches(v: unknown, t: string): boolean {
  const actual = typeOf(v);
  return actual === t || (t === "number" && actual === "integer");
}

export function validate(schema: any, value: unknown, path = "$"): string[] {
  const errors: string[] = [];
  if (schema === true || schema === undefined) return errors;
  if (schema === false) return [`${path}: not allowed`];
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`json-schema helper: keyword ${k} at ${path} is not supported`);
  if (schema.type !== undefined) {
    const types: string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(value, t))) return [`${path}: expected ${types.join("|")}, got ${typeOf(value)}`];
  }
  if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${path}: expected ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(value))) errors.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.pattern !== undefined && !new RegExp(schema.pattern, "u").test(value)) errors.push(`${path}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${path}: below ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) errors.push(`${path}: above ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) errors.push(`${path}: more than ${schema.maxItems} items`);
    if (schema.uniqueItems && new Set(value.map((v) => JSON.stringify(v))).size !== value.length) errors.push(`${path}: items are not unique`);
    if (schema.items !== undefined) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${path}[${i}]`)));
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const r of schema.required ?? []) if (!(r in obj)) errors.push(`${path}: missing ${r}`);
    if (schema.minProperties !== undefined && Object.keys(obj).length < schema.minProperties) errors.push(`${path}: fewer than ${schema.minProperties} members`);
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(obj)) {
      if (k in props) errors.push(...validate(props[k], v, `${path}.${k}`));
      else if (schema.additionalProperties !== undefined) errors.push(...validate(schema.additionalProperties, v, `${path}.${k}`));
      if (schema.propertyNames !== undefined) errors.push(...validate(schema.propertyNames, k, `${path}{${k}}`));
    }
  }
  if (schema.if !== undefined) {
    const holds = validate(schema.if, value, path).length === 0;
    if (holds && schema.then !== undefined) errors.push(...validate(schema.then, value, path));
    if (!holds && schema.else !== undefined) errors.push(...validate(schema.else, value, path));
  }
  return errors;
}
