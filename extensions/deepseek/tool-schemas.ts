import type {
  AnyAgentTool,
  ProviderNormalizeToolSchemasContext,
  ProviderToolSchemaDiagnostic,
} from "kaijibot/plugin-sdk/plugin-entry";

// DeepSeek's tool-calling endpoint rejects JSON Schema unions (anyOf/oneOf/
// allOf), which MCP servers routinely emit. Flatten each union onto its first
// non-null branch; a null branch becomes `nullable: true` on the flattened
// schema instead of a union member.

const UNION_KEYWORDS = ["anyOf", "oneOf", "allOf"] as const;

type SchemaRecord = Record<string, unknown>;

function isNullTypeBranch(branch: unknown): boolean {
  return (
    branch !== null &&
    typeof branch === "object" &&
    !Array.isArray(branch) &&
    (branch as SchemaRecord).type === "null"
  );
}

function flattenUnionValue(
  value: unknown,
): { schema: SchemaRecord; nullable: boolean } | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const branches = value.filter((branch) => !isNullTypeBranch(branch));
  const nullable = value.some((branch) => isNullTypeBranch(branch));
  const base = branches.find(
    (branch) => branch !== null && typeof branch === "object" && !Array.isArray(branch),
  );
  if (!base) {
    return undefined;
  }
  return { schema: { ...(base as SchemaRecord) }, nullable };
}

function flattenSchemaUnions(schema: unknown): unknown {
  if (!schema || typeof schema !== "object") {
    return schema;
  }
  if (Array.isArray(schema)) {
    return schema.map(flattenSchemaUnions);
  }
  const record = schema as SchemaRecord;
  let flattened: { schema: SchemaRecord; nullable: boolean } | undefined;
  let holderKeys: SchemaRecord = {};
  for (const [key, value] of Object.entries(record)) {
    if ((UNION_KEYWORDS as readonly string[]).includes(key)) {
      flattened ??= flattenUnionValue(value);
      continue;
    }
    holderKeys[key] = value;
  }
  if (!flattened) {
    const cleaned: SchemaRecord = {};
    for (const [key, value] of Object.entries(holderKeys)) {
      cleaned[key] = flattenSchemaUnions(value);
    }
    return cleaned;
  }
  const merged: SchemaRecord = { ...flattened.schema, ...holderKeys };
  if (flattened.nullable) {
    merged.nullable = true;
  }
  return flattenSchemaUnions(merged);
}

export function normalizeDeepSeekToolSchemas(
  ctx: ProviderNormalizeToolSchemasContext,
): AnyAgentTool[] {
  return ctx.tools.map((tool) => {
    if (!tool.parameters || typeof tool.parameters !== "object") {
      return tool;
    }
    return {
      ...tool,
      parameters: flattenSchemaUnions(tool.parameters) as AnyAgentTool["parameters"],
    };
  });
}

function findUnionViolations(schema: unknown, path: string): string[] {
  if (!schema || typeof schema !== "object") {
    return [];
  }
  if (Array.isArray(schema)) {
    return schema.flatMap((entry, index) => findUnionViolations(entry, `${path}[${index}]`));
  }
  const record = schema as SchemaRecord;
  const violations: string[] = [];
  for (const keyword of UNION_KEYWORDS) {
    if (keyword in record) {
      violations.push(`${path}.${keyword}`);
    }
  }
  for (const [key, value] of Object.entries(record)) {
    if (value !== null && typeof value === "object") {
      violations.push(...findUnionViolations(value, `${path}.${key}`));
    }
  }
  return violations;
}

export function inspectDeepSeekToolSchemas(
  ctx: ProviderNormalizeToolSchemasContext,
): ProviderToolSchemaDiagnostic[] {
  return ctx.tools.flatMap((tool, toolIndex) => {
    const violations = findUnionViolations(tool.parameters, `${tool.name}.parameters`);
    if (violations.length === 0) {
      return [];
    }
    return [{ toolName: tool.name, toolIndex, violations }];
  });
}
