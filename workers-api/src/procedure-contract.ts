// Pure contracts for . HTTP authorization and persistence are separate layers.
export interface ProcedureDefinition {
  pageId: string;
  revision: number;
  stepIds: string[];
}
export interface ProcedureCompletion {
  pageId: string;
  revision: number;
  completedStepIds: string[];
}
export interface ProcedureStepChange {
  pageId: string;
  stepId: string;
  definitionRevision: number;
  progressRevision: number;
  completed: boolean;
}
export type ProcedureResumeReference =
  | { kind: "step"; stepId: string }
  | { kind: "empty" | "unset" | "removed" };

type ErrorCode = "INVALID_INPUT" | "PAGE_MISMATCH" | "DEFINITION_CHANGED" |
  "PROGRESS_CHANGED" | "STEP_NOT_FOUND" | "REVISION_LIMIT" | "RECORD_LIMIT";
export class ProcedureContractError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super("Procedure contract rejected the operation");
    this.name = "ProcedureContractError";
    this.code = code;
  }
}

export const PROCEDURE_MAX_STEPS = 500;
export const PROCEDURE_MAX_COMPLETION_RECORDS = 5000;
const reject = (code: ErrorCode): never => { throw new ProcedureContractError(code); };

function fields(input: unknown, names: string[]): Record<string, unknown> {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return reject("INVALID_INPUT");
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) return reject("INVALID_INPUT");
  const keys = Reflect.ownKeys(input);
  if (keys.length !== names.length || keys.some((key) => typeof key !== "string" || !names.includes(key))) return reject("INVALID_INPUT");
  return input as Record<string, unknown>;
}
function identifier(value: unknown): string {
  // Opaque common-page/step IDs; allocation is outside this contract.
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value)) return reject("INVALID_INPUT");
  return value;
}
function revision(value: unknown, minimum: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) return reject("INVALID_INPUT");
  return value;
}
function identifiers(value: unknown, maximum: number): string[] {
  if (!Array.isArray(value) || value.length > maximum) return reject("INVALID_INPUT");
  const result = Array.from(value, identifier);
  if (new Set(result).size !== result.length) return reject("INVALID_INPUT");
  return result;
}
function samePage(first: string, second: string): void {
  if (first !== second) reject("PAGE_MISMATCH");
}

export function validateProcedureDefinition(input: unknown): ProcedureDefinition {
  const data = fields(input, ["pageId", "revision", "stepIds"]);
  return { pageId: identifier(data.pageId), revision: revision(data.revision, 1), stepIds: identifiers(data.stepIds, PROCEDURE_MAX_STEPS) };
}
function completion(input: unknown): ProcedureCompletion {
  const data = fields(input, ["pageId", "revision", "completedStepIds"]);
  return { pageId: identifier(data.pageId), revision: revision(data.revision, 0), completedStepIds: identifiers(data.completedStepIds, PROCEDURE_MAX_COMPLETION_RECORDS) };
}
function stepChange(input: unknown): ProcedureStepChange {
  const data = fields(input, ["pageId", "stepId", "definitionRevision", "progressRevision", "completed"]);
  if (typeof data.completed !== "boolean") return reject("INVALID_INPUT");
  return {
    pageId: identifier(data.pageId), stepId: identifier(data.stepId),
    definitionRevision: revision(data.definitionRevision, 1), progressRevision: revision(data.progressRevision, 0), completed: data.completed,
  };
}

export function procedureProgress(definitionInput: unknown, completionInput: unknown) {
  const definition = validateProcedureDefinition(definitionInput);
  const state = completion(completionInput);
  samePage(definition.pageId, state.pageId);
  const completedIds = new Set(state.completedStepIds);
  const completed = definition.stepIds.filter((id) => completedIds.has(id)).length;
  return { total: definition.stepIds.length, completed, remaining: definition.stepIds.length - completed };
}

export function setProcedureStepCompletion(definitionInput: unknown, completionInput: unknown, changeInput: unknown): ProcedureCompletion {
  const definition = validateProcedureDefinition(definitionInput);
  const state = completion(completionInput);
  const change = stepChange(changeInput);
  samePage(definition.pageId, state.pageId);
  samePage(definition.pageId, change.pageId);
  if (definition.revision !== change.definitionRevision) return reject("DEFINITION_CHANGED");
  if (!definition.stepIds.includes(change.stepId)) return reject("STEP_NOT_FOUND");
  const completed = new Set(state.completedStepIds);
  // A lost response can be replayed safely when the requested state already holds.
  if (completed.has(change.stepId) === change.completed) return state;
  if (state.revision !== change.progressRevision) return reject("PROGRESS_CHANGED");
  if (state.revision === Number.MAX_SAFE_INTEGER) return reject("REVISION_LIMIT");
  if (change.completed) completed.add(change.stepId);
  else completed.delete(change.stepId);
  if (completed.size > PROCEDURE_MAX_COMPLETION_RECORDS) return reject("RECORD_LIMIT");
  // Retain removed-step records, but never count them as current steps.
  return { ...state, revision: state.revision + 1, completedStepIds: [...completed] };
}

export function inspectProcedureResumeReference(definitionInput: unknown, referenceInput: unknown): ProcedureResumeReference {
  const definition = validateProcedureDefinition(definitionInput);
  let stepId: string | null = null;
  if (referenceInput !== null) {
    const reference = fields(referenceInput, ["pageId", "stepId"]);
    samePage(definition.pageId, identifier(reference.pageId));
    stepId = reference.stepId === null ? null : identifier(reference.stepId);
  }
  if (!definition.stepIds.length) return { kind: "empty" };
  if (stepId === null) return { kind: "unset" };
  if (!definition.stepIds.includes(stepId)) return { kind: "removed" };
  return { kind: "step", stepId };
}
