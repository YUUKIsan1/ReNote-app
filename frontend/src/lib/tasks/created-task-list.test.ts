import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  mergeCreatedTask,
  shouldFetchCreatedTask,
  shouldLoadMoreForCreatedTask,
} from "./created-task-list.ts"

describe("shouldLoadMoreForCreatedTask", () => {
  it("loads the next page only when the created Task is still missing", () => {
    assert.equal(
      shouldLoadMoreForCreatedTask({
        createdTaskId: "9",
        loading: false,
        loadingMore: false,
        nextCursor: "cursor",
        taskIds: ["1", "2"],
      }),
      true,
    )
    assert.equal(
      shouldLoadMoreForCreatedTask({
        createdTaskId: "9",
        loading: false,
        loadingMore: false,
        nextCursor: "cursor",
        taskIds: ["9"],
      }),
      false,
    )
    assert.equal(
      shouldLoadMoreForCreatedTask({
        createdTaskId: "9",
        loading: false,
        loadingMore: false,
        nextCursor: null,
        taskIds: ["1"],
      }),
      false,
    )
  })
})

describe("shouldFetchCreatedTask", () => {
  it("fetches the created Task after pages are exhausted", () => {
    assert.equal(
      shouldFetchCreatedTask({
        createdTaskId: "9",
        loading: false,
        loadingMore: false,
        nextCursor: null,
        taskIds: ["1"],
      }),
      true,
    )
    assert.equal(
      shouldFetchCreatedTask({
        createdTaskId: "9",
        loading: false,
        loadingMore: false,
        nextCursor: "cursor",
        taskIds: ["1"],
      }),
      false,
    )
  })
})

describe("mergeCreatedTask", () => {
  it("prepends a missing Task for the same Project", () => {
    assert.deepEqual(
      mergeCreatedTask(
        [{ id: "1", project_id: "42" }],
        { id: "9", project_id: "42" },
        "42",
      ).map((task) => task.id),
      ["9", "1"],
    )
  })

  it("ignores a Task that belongs to another Project", () => {
    assert.deepEqual(
      mergeCreatedTask(
        [{ id: "1", project_id: "42" }],
        { id: "9", project_id: "7" },
        "42",
      ).map((task) => task.id),
      ["1"],
    )
  })
})
