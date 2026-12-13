/**
 * The JSON Schema (draft 2020-12) keywords the ERC-8523, ERC-8506 and ERC-8548 schemas use, and nothing more: type, const,
 * enum, required, properties, additionalProperties, propertyNames, items, contains, minItems, maxItems, uniqueItems,
 * minProperties, minLength, maxLength, pattern, format (date-time checked; other formats are annotations), minimum,
 * maximum, if/then/else, oneOf, anyOf, allOf. Enough to validate documents against the upstream schemas without a schema
 * library in the package; a keyword outside this list fails loudly so a newer schema is not half-checked.
 */
const KNOWN = new Set(["$schema", "$id", "$ref", "$defs", "title", "description", "type", "const", "enum", "required", "properties", "additionalProperties", "propertyNames", "items", "contains", "minItems", "maxItems", "uniqueItems", "minProperties", "minLength", "maxLength", "pattern", "format", "minimum", "maximum", "if", "then", "else", "oneOf", "anyOf", "allOf"]);

/** RFC 3339 date-time (the `format` the ERC-8548 timestamps name). */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/;

/** Schemas a `$ref` may name (`file.json#/$defs/name`, or `#/$defs/name` within the schema being validated), registered by the caller. */
const REFS = new Map<string, any>();
export function registerSchema(id: string, schema: any): void {
  REFS.set(id, schema);
}
function resolveRef(ref: string, root: any): any {
  const [file, pointer = ""] = ref.split("#");
  let node = file ? REFS.get(file) : root;
  if (node === undefined) throw new Error(`json-schema helper: unknown schema ${file}`);
  const doc = node;
  for (const part of pointer.split("/").filter(Boolean)) node = node?.[part];
  if (node === undefined) throw new Error(`json-schema helper: ${ref} does not resolve`);
  return { schema: node, root: doc };
}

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

export function validate(schema: any, value: unknown, path = "$", root: any = schema): string[] {
  const errors: string[] = [];
  if (schema === true || schema === undefined) return errors;
  if (schema === false) return [`${path}: not allowed`];
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`json-schema helper: keyword ${k} at ${path} is not supported`);
  if (schema.$ref !== undefined) {
    const r = resolveRef(schema.$ref, root);
    errors.push(...validate(r.schema, value, path, r.root));
  }
  if (schema.allOf !== undefined) for (const s of schema.allOf as any[]) errors.push(...validate(s, value, path, root));
  if (schema.oneOf !== undefined) {
    const passing = (schema.oneOf as any[]).filter((s) => validate(s, value, path, root).length === 0).length;
    if (passing !== 1) errors.push(`${path}: matches ${passing} of the oneOf alternatives, not exactly one`);
  }
  if (schema.anyOf !== undefined) {
    // ERC-8523 0.1.3's window limit: a maximum age, a minimum duration, or both
    if (!(schema.anyOf as any[]).some((s) => validate(s, value, path, root).length === 0)) errors.push(`${path}: matches none of the anyOf alternatives`);
  }
  if (schema.type !== undefined) {
    const types: string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => typeMatches(value, t))) return [`${path}: expected ${types.join("|")}, got ${typeOf(value)}`];
  }
  if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) errors.push(`${path}: expected ${JSON.stringify(schema.const)}`);
  if (schema.enum && !schema.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(value))) errors.push(`${path}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`);
  if (typeof value === "string") {
    if (schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: shorter than ${schema.minLength}`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) errors.push(`${path}: longer than ${schema.maxLength}`);
    if (schema.format === "date-time" && !(DATE_TIME.test(value) && !Number.isNaN(Date.parse(value)))) errors.push(`${path}: ${JSON.stringify(value)} is not an RFC 3339 date-time`);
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
    if (schema.items !== undefined) value.forEach((v, i) => errors.push(...validate(schema.items, v, `${path}[${i}]`, root)));
    if (schema.contains !== undefined && !value.some((v) => validate(schema.contains, v, path, root).length === 0)) errors.push(`${path}: contains no item matching ${JSON.stringify(schema.contains)}`);
  }
  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const r of schema.required ?? []) if (!(r in obj)) errors.push(`${path}: missing ${r}`);
    if (schema.minProperties !== undefined && Object.keys(obj).length < schema.minProperties) errors.push(`${path}: fewer than ${schema.minProperties} members`);
    const props = schema.properties ?? {};
    for (const [k, v] of Object.entries(obj)) {
      if (k in props) errors.push(...validate(props[k], v, `${path}.${k}`, root));
      else if (schema.additionalProperties !== undefined) errors.push(...validate(schema.additionalProperties, v, `${path}.${k}`, root));
      if (schema.propertyNames !== undefined) errors.push(...validate(schema.propertyNames, k, `${path}{${k}}`, root));
    }
  }
  if (schema.if !== undefined) {
    const holds = validate(schema.if, value, path, root).length === 0;
    if (holds && schema.then !== undefined) errors.push(...validate(schema.then, value, path, root));
    if (!holds && schema.else !== undefined) errors.push(...validate(schema.else, value, path, root));
  }
  return errors;
}
