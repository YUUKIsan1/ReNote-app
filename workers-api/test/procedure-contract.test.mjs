import assert from "node:assert/strict";
import test from "node:test";
import {
  inspectProcedureResumeReference,
  procedureProgress,
  setProcedureStepCompletion,
  validateProcedureDefinition,
  ProcedureContractError,
} from "../src/procedure-contract.ts";

const definition = (overrides = {}) => ({ pageId: "page-a", revision: 1, stepIds: ["step-a", "step-b", "step-c"], ...overrides });
const progress = (overrides = {}) => ({ pageId: "page-a", revision: 0, completedStepIds: [], ...overrides });
const change = (overrides = {}) => ({ pageId: "page-a", stepId: "step-b", definitionRevision: 1, progressRevision: 0, completed: true, ...overrides });
const rejects = (code) => (error) => error instanceof ProcedureContractError && error.code === code;

test("completing the second of three steps survives serialization and can be undone", () => {
  const done = setProcedureStepCompletion(definition(), progress(), change());
  assert.deepEqual(procedureProgress(definition(), JSON.parse(JSON.stringify(done))), { total: 3, completed: 1, remaining: 2 });
  const undone = setProcedureStepCompletion(definition(), done, change({ progressRevision: 1, completed: false }));
  assert.equal(undone.revision, 2);
  assert.deepEqual(procedureProgress(definition(), undone), { total: 3, completed: 0, remaining: 3 });
});

test("an absolute same-value update does not toggle completion or advance the revision", () => {
  const state = progress({ revision: 4, completedStepIds: ["step-b"] });
  assert.deepEqual(setProcedureStepCompletion(definition(), state, change({ progressRevision: 4 })), state);
});

test("reordering a definition keeps completion attached to stable step IDs", () => {
  const state = progress({ completedStepIds: ["step-b"] });
  const reordered = definition({ revision: 2, stepIds: ["step-c", "step-a", "step-b"] });
  assert.deepEqual(procedureProgress(reordered, state), { total: 3, completed: 1, remaining: 2 });
  const changed = setProcedureStepCompletion(reordered, state, change({ stepId: "step-a", definitionRevision: 2 }));
  assert.deepEqual(changed.completedStepIds, ["step-b", "step-a"]);
});

test("removed completion is retained without counting it as a new step", () => {
  const state = progress({ completedStepIds: ["removed-step", "step-b"] });
  const current = definition({ revision: 2, stepIds: ["new-step", "step-b"] });
  assert.deepEqual(procedureProgress(current, state), { total: 2, completed: 1, remaining: 1 });
  const changed = setProcedureStepCompletion(current, state, change({ stepId: "new-step", definitionRevision: 2 }));
  assert.deepEqual(changed.completedStepIds, ["removed-step", "step-b", "new-step"]);
});

test("a stale definition or stale progress cannot overwrite a newer save", () => {
  assert.throws(() => setProcedureStepCompletion(definition({ revision: 2 }), progress(), change()), rejects("DEFINITION_CHANGED"));
  assert.throws(() => setProcedureStepCompletion(definition(), progress({ revision: 2 }), change()), rejects("PROGRESS_CHANGED"));
});

test("a step absent from the definition cannot be marked complete", () => {
  assert.throws(() => setProcedureStepCompletion(definition(), progress(), change({ stepId: "unknown-step" })), rejects("STEP_NOT_FOUND"));
});

test("cross-page progress, mutations and resume references are rejected", () => {
  assert.throws(() => procedureProgress(definition(), progress({ pageId: "page-b" })), rejects("PAGE_MISMATCH"));
  assert.throws(() => setProcedureStepCompletion(definition(), progress(), change({ pageId: "page-b" })), rejects("PAGE_MISMATCH"));
  assert.throws(() => inspectProcedureResumeReference(definition(), { pageId: "page-b", stepId: "step-b" }), rejects("PAGE_MISMATCH"));
});

test("an empty procedure is distinct from one with all steps completed", () => {
  assert.deepEqual(procedureProgress(definition({ stepIds: [] }), progress()), { total: 0, completed: 0, remaining: 0 });
  assert.deepEqual(procedureProgress(definition(), progress({ completedStepIds: ["step-a", "step-b", "step-c"] })), { total: 3, completed: 3, remaining: 0 });
});

test("resume keeps an existing completed step and never substitutes an array index", () => {
  const reordered = definition({ revision: 2, stepIds: ["step-c", "step-b", "step-a"] });
  assert.deepEqual(inspectProcedureResumeReference(reordered, { pageId: "page-a", stepId: "step-b" }), { kind: "step", stepId: "step-b" });
  assert.deepEqual(inspectProcedureResumeReference(definition(), { pageId: "page-a", stepId: "removed-step" }), { kind: "removed" });
  assert.deepEqual(inspectProcedureResumeReference(definition(), null), { kind: "unset" });
  assert.deepEqual(inspectProcedureResumeReference(definition({ stepIds: [] }), null), { kind: "empty" });
});

test("duplicate IDs, giant definitions and malformed IDs fail without truncation", () => {
  assert.throws(() => validateProcedureDefinition(definition({ stepIds: ["step-a", "step-a"] })), rejects("INVALID_INPUT"));
  assert.throws(() => validateProcedureDefinition(definition({ stepIds: Array.from({ length: 501 }, (_, n) => `step-${n}`) })), rejects("INVALID_INPUT"));
  assert.throws(() => validateProcedureDefinition(definition({ pageId: " page-a " })), rejects("INVALID_INPUT"));
  assert.throws(() => validateProcedureDefinition(definition({ stepIds: ["step/other"] })), rejects("INVALID_INPUT"));
});

test("strict input rejects coerced booleans, unsafe versions and unexpected fields", () => {
  for (const completed of ["false", 0, null, [], {}]) assert.throws(() => setProcedureStepCompletion(definition(), progress(), change({ completed })), rejects("INVALID_INPUT"));
  for (const revision of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", true]) assert.throws(() => validateProcedureDefinition(definition({ revision })), rejects("INVALID_INPUT"));
  assert.throws(() => setProcedureStepCompletion(definition(), progress(), change({ userId: "another-user" })), rejects("INVALID_INPUT"));
  assert.throws(() => procedureProgress(definition(), progress({ completedStepIds: ["step-a", "step-a"] })), rejects("INVALID_INPUT"));
});

test("a progress version cannot overflow", () => {
  assert.throws(() => setProcedureStepCompletion(definition(), progress({ revision: Number.MAX_SAFE_INTEGER }), change({ progressRevision: Number.MAX_SAFE_INTEGER })), rejects("REVISION_LIMIT"));
});

test("the contract never modifies caller-owned definitions, state or commands", () => {
  const source = Object.freeze({ ...definition(), stepIds: Object.freeze(["step-a", "step-b", "step-c"]) });
  const state = Object.freeze({ ...progress(), completedStepIds: Object.freeze([]) });
  const command = Object.freeze(change());
  setProcedureStepCompletion(source, state, command);
  assert.deepEqual(state.completedStepIds, []);
  assert.deepEqual(source.stepIds, ["step-a", "step-b", "step-c"]);
  const validated = validateProcedureDefinition(source);
  validated.stepIds.push("step-d");
  assert.equal(source.stepIds.length, 3);
});


test("competing writers cannot lose another step's completion", () => {
  const saved = setProcedureStepCompletion(definition(), progress(), change());
  assert.throws(() => setProcedureStepCompletion(definition(), saved, change({ stepId: "step-c" })), rejects("PROGRESS_CHANGED"));
  const confirmed = setProcedureStepCompletion(definition(), saved, change({ stepId: "step-c", progressRevision: 1 }));
  assert.deepEqual(confirmed.completedStepIds, ["step-b", "step-c"]);
});

test("completion record capacity is an explicit failure, never a history truncation", () => {
  const archived = Array.from({ length: 5000 }, (_, n) => `removed-${n}`);
  const state = progress({ completedStepIds: archived });
  assert.throws(() => setProcedureStepCompletion(definition(), state, change()), rejects("RECORD_LIMIT"));
  assert.equal(state.completedStepIds.length, 5000);
  assert.throws(() => procedureProgress(definition(), progress({ completedStepIds: [...archived, "step-b"] })), rejects("INVALID_INPUT"));
});

test("sparse arrays and non-plain objects cannot bypass validation", () => {
  assert.throws(() => validateProcedureDefinition(definition({ stepIds: Array(1) })), rejects("INVALID_INPUT"));
  assert.throws(() => validateProcedureDefinition(Object.assign(Object.create({}), definition())), rejects("INVALID_INPUT"));
  assert.throws(() => validateProcedureDefinition({ ...definition(), unexpected: true }), rejects("INVALID_INPUT"));
});

test("a lost completion response can be retried after other steps have also been saved", () => {
  const request = change();
  const firstSave = setProcedureStepCompletion(definition(), progress(), request);
  const laterSave = setProcedureStepCompletion(definition(), firstSave, change({ stepId: "step-c", progressRevision: 1 }));
  assert.deepEqual(setProcedureStepCompletion(definition(), laterSave, request), laterSave);
  assert.equal(laterSave.revision, 2);
  assert.deepEqual(laterSave.completedStepIds, ["step-b", "step-c"]);
});

test("a stale request for an already incomplete step is also a no-op", () => {
  const state = progress({ revision: 4, completedStepIds: ["step-a"] });
  const result = setProcedureStepCompletion(definition(), state, change({ completed: false }));
  assert.deepEqual(result, state);
  assert.equal(result.revision, 4);
});

test("same-value retries still validate the page, definition and target step", () => {
  const state = progress({ revision: 4, completedStepIds: ["step-b"] });
  assert.throws(() => setProcedureStepCompletion(definition(), state, change({ pageId: "page-b" })), rejects("PAGE_MISMATCH"));
  assert.throws(() => setProcedureStepCompletion(definition({ revision: 2 }), state, change()), rejects("DEFINITION_CHANGED"));
  assert.throws(() => setProcedureStepCompletion(definition(), state, change({ stepId: "removed-step", completed: false })), rejects("STEP_NOT_FOUND"));
});

test("a stale retry cannot restore completion after another editor cleared it", () => {
  const original = change();
  const done = setProcedureStepCompletion(definition(), progress(), original);
  const cleared = setProcedureStepCompletion(definition(), done, change({ progressRevision: 1, completed: false }));
  assert.throws(() => setProcedureStepCompletion(definition(), cleared, original), rejects("PROGRESS_CHANGED"));
  assert.deepEqual(cleared.completedStepIds, []);
  assert.equal(cleared.revision, 2);
});
