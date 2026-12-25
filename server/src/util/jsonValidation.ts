/**
 * Runtime JSON validators for Pike subprocess responses.
 *
 * Every response from the Pike worker is `JSON.parse`'d into `unknown`.
 * These guard functions validate the shape at runtime and return a typed
 * object — replacing bare `as unknown as T` casts with fail-fast checks
 * that surface malformed data as explicit errors.
 *
 * TigerStyle: safety-first, explicit error handling, no hidden state.
 */

import type {
  DiagnoseResult,
  StrictTypesAnswer,
  AutodocResult,
  TypeAtResult,
  TypeMember,
  ResolveResult,
  PikeDiagnostic,
} from "../features/pikeWorker.js";

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Assert that `value` is a plain object (not null, not array). */
function assertObject(value: unknown, label: string): asserts value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Validation failed: ${label} — expected object, got ${typeof value}`);
  }
}

/** Assert that `value` is a string. */
function assertString(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string") {
    throw new Error(`Validation failed: ${label} — expected string, got ${typeof value}`);
  }
}

/** Assert that `value` is a number (finite, not NaN). */
function assertNumber(value: unknown, label: string): asserts value is number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`Validation failed: ${label} — expected number, got ${typeof value}`);
  }
}

/** Assert that `value` is a boolean. */
function assertBoolean(value: unknown, label: string): asserts value is boolean {
  if (typeof value !== "boolean") {
    throw new Error(`Validation failed: ${label} — expected boolean, got ${typeof value}`);
  }
}

/** Check if value is a plain object (non-asserting, for conditionals). */
function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// ---------------------------------------------------------------------------
// PikeResponse envelope
// ---------------------------------------------------------------------------

export interface PikeResponse {
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

/**
 * Validate a raw JSON-parse result as a PikeResponse envelope.
 * Returns the typed PikeResponse or throws on malformed data.
 */
export function validatePikeResponse(raw: unknown): PikeResponse {
  assertObject(raw, "PikeResponse");

  // Required: id (number)
  assertNumber(raw["id"], "PikeResponse.id");

  // Optional: error — must be { code: number, message: string } if present
  if ("error" in raw && raw.error !== undefined) {
    assertObject(raw["error"], "PikeResponse.error");
    assertNumber(raw["error"]["code"], "PikeResponse.error.code");
    assertString(raw["error"]["message"], "PikeResponse.error.message");
  }

  // Optional: result — must be an object if present
  if ("result" in raw && raw.result !== undefined) {
    assertObject(raw["result"], "PikeResponse.result");
  }

  return raw as unknown as PikeResponse;
}

// ---------------------------------------------------------------------------
// Per-method result validators
// ---------------------------------------------------------------------------

/**
 * Validate a PikeDiagnostic array element.
 */
function validatePikeDiagnostic(raw: unknown, index: number): PikeDiagnostic {
  assertObject(raw, `PikeDiagnostic[${index}]`);
  assertNumber(raw["line"], `PikeDiagnostic[${index}].line`);
  assertString(raw["severity"], `PikeDiagnostic[${index}].severity`);

  // severity must be "error" or "warning"
  if (raw["severity"] !== "error" && raw["severity"] !== "warning") {
    throw new Error(
      `Validation failed: PikeDiagnostic[${index}].severity — expected "error"|"warning", got "${raw["severity"]}"`,
    );
  }

  assertString(raw["message"], `PikeDiagnostic[${index}].message`);

  // Optional fields
  if ("expected_type" in raw && raw["expected_type"] !== undefined) {
    assertString(raw["expected_type"], `PikeDiagnostic[${index}].expected_type`);
  }
  if ("actual_type" in raw && raw["actual_type"] !== undefined) {
    assertString(raw["actual_type"], `PikeDiagnostic[${index}].actual_type`);
  }
  if ("code" in raw && raw["code"] !== undefined) {
    assertString(raw["code"], `PikeDiagnostic[${index}].code`);
  }

  return raw as unknown as PikeDiagnostic;
}

/**
 * Validate a diagnose method result.
 */
export function validateDiagnoseResult(raw: unknown): DiagnoseResult {
  assertObject(raw, "DiagnoseResult");

  // Required: diagnostics (array)
  const diagnostics = raw["diagnostics"];
  if (!Array.isArray(diagnostics)) {
    throw new Error(`Validation failed: DiagnoseResult.diagnostics — expected array, got ${typeof diagnostics}`);
  }

  diagnostics.forEach(validatePikeDiagnostic);

  // Required: exit_code (number)
  assertNumber(raw["exit_code"], "DiagnoseResult.exit_code");

  // Optional: timedOut
  if ("timedOut" in raw && raw["timedOut"] !== undefined) {
    assertBoolean(raw["timedOut"], "DiagnoseResult.timedOut");
  }

  // Optional: truncated
  if ("truncated" in raw && raw["truncated"] !== undefined) {
    assertBoolean(raw["truncated"], "DiagnoseResult.truncated");
  }

  // Optional: has_program
  if ("has_program" in raw && raw["has_program"] !== undefined) {
    assertBoolean(raw["has_program"], "DiagnoseResult.has_program");
  }

  const { strict_types: strictTypes, ...result } = raw;
  return {
    ...result as unknown as DiagnoseResult,
    ...(strictTypes === undefined ? {} : { strictTypes: validateStrictTypesAnswer(strictTypes) }),
  };
}

const STRICT_TYPES_STATES: readonly unknown[] = ["compiled", "declared", "skipped"] satisfies StrictTypesAnswer["state"][];

function validateStrictTypesAnswer(raw: unknown): StrictTypesAnswer {
  assertObject(raw, "StrictTypesAnswer");
  if (!STRICT_TYPES_STATES.includes(raw["state"])) {
    throw new Error(`Validation failed: StrictTypesAnswer.state — got ${JSON.stringify(raw["state"])}`);
  }
  if (!Array.isArray(raw["diagnostics"])) throw new Error("Validation failed: StrictTypesAnswer.diagnostics — expected array");
  raw["diagnostics"].forEach(validatePikeDiagnostic);
  assertNumber(raw["omitted"], "StrictTypesAnswer.omitted");
  return raw as unknown as StrictTypesAnswer;
}

/**
 * Validate an autodoc method result.
 */
export function validateAutodocResult(raw: unknown): AutodocResult {
  assertObject(raw, "AutodocResult");
  assertString(raw["xml"], "AutodocResult.xml");

  // Optional: error
  if ("error" in raw && raw["error"] !== undefined) {
    assertString(raw["error"], "AutodocResult.error");
  }

  return raw as unknown as AutodocResult;
}

/**
 * Validate a typeAt method result: `{ type, members? }`, or `{ failure, line }`
 * when the compiler did not reach the expression.
 */
export function validateTypeAtResult(raw: unknown): TypeAtResult {
  assertObject(raw, "TypeAtResult");
  if ("failure" in raw) {
    assertString(raw["failure"], "TypeAtResult.failure");
    assertNumber(raw["line"], "TypeAtResult.line");
    return { status: "failed", message: raw["failure"], line: raw["line"] };
  }
  assertString(raw["type"], "TypeAtResult.type");
  const members = raw["members"];
  if (members === undefined) return { status: "typed", type: raw["type"], members: null };
  if (!Array.isArray(members)) {
    throw new Error(`Validation failed: TypeAtResult.members — expected array, got ${typeof members}`);
  }
  for (const [i, member] of members.entries()) {
    assertObject(member, `TypeAtResult.members[${i}]`);
    assertString(member["name"], `TypeAtResult.members[${i}].name`);
    assertString(member["type"], `TypeAtResult.members[${i}].type`);
    assertBoolean(member["isProtected"], `TypeAtResult.members[${i}].isProtected`);
  }
  const answer = { status: "typed", type: raw["type"], members: members as TypeMember[] } as const;
  return raw["truncated"] === true ? { ...answer, truncated: true } : answer;
}

/**
 * Validate a resolve method result.
 */
export function validateResolveResult(raw: unknown): ResolveResult {
  assertObject(raw, "ResolveResult");

  // Required: resolved (boolean)
  assertBoolean(raw["resolved"], "ResolveResult.resolved");

  // Optional string fields
  // Introspect emits `source_file: null` / `source_line` absent for symbols
  // whose location it cannot determine (e.g. inner classes). Treat null like
  // absent — a missing location must not discard an otherwise-valid result.
  const optionalStrings = ["name", "kind", "source_file", "error"] as const;
  for (const field of optionalStrings) {
    if (field in raw && raw[field] != null) {
      assertString(raw[field], `ResolveResult.${field}`);
    }
  }

  // Optional: source_line (number)
  if ("source_line" in raw && raw["source_line"] != null) {
    assertNumber(raw["source_line"], "ResolveResult.source_line");
  }

  // Validate typed array fields: methods, constants, inherits
  validateTypedArrayField(raw, "methods");
  validateTypedArrayField(raw, "constants");
  validateTypedArrayField(raw, "inherits");

  // Optional string array fields
  const stringArrayFields = [
    "inherited_methods",
    "inherited_constants",
  ] as const;

  for (const field of stringArrayFields) {
    if (field in raw && raw[field] !== undefined) {
      const arr = raw[field];
      if (!Array.isArray(arr)) {
        throw new Error(`Validation failed: ResolveResult.${field} — expected array, got ${typeof arr}`);
      }
      for (let i = 0; i < arr.length; i++) {
        assertString(arr[i], `ResolveResult.${field}[${i}]`);
      }
    }
  }

  return raw as unknown as ResolveResult;
}

function validateTypedArrayField(raw: Record<string, unknown>, field: "methods" | "constants" | "inherits"): void {
  if (!(field in raw) || raw[field] === undefined) return;
  const arr = raw[field];
  if (!Array.isArray(arr)) {
    throw new Error(`Validation failed: ResolveResult.${field} — expected array, got ${typeof arr}`);
  }
  for (let i = 0; i < arr.length; i++) {
    assertObject(arr[i], `ResolveResult.${field}[${i}]`);
    assertString(arr[i]["name"], `ResolveResult.${field}[${i}].name`);
    // null source_file/source_line means "location unknown" — tolerate it.
    if ("source_file" in arr[i] && arr[i]["source_file"] != null) {
      assertString(arr[i]["source_file"], `ResolveResult.${field}[${i}].source_file`);
    }
    if ("source_line" in arr[i] && arr[i]["source_line"] != null) {
      assertNumber(arr[i]["source_line"], `ResolveResult.${field}[${i}].source_line`);
    }
  }
}

/**
 * Validate a ping method result.
 */
export function validatePingResult(raw: unknown): { status: string; pike_version: string } {
  assertObject(raw, "PingResult");
  assertString(raw["status"], "PingResult.status");
  assertString(raw["pike_version"], "PingResult.pike_version");

  return raw as { status: string; pike_version: string };
}
