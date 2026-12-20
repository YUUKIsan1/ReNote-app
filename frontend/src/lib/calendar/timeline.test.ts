import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  DAY_HOUR_HEIGHT,
  capColumnHeights,
  eventBlockLanePosition,
  eventBlockMetrics,
  eventBlockMetricsOnDay,
  eventClockLabelOnDay,
  eventContinuesFromPreviousDay,
  eventContinuesToNextDay,
  isEventAfterTimeline,
  isEventBeforeTimeline,
  nowIndicatorTop,
  packTimelineColumns,
  timelineHeight,
  timelineHours,
  timelineWindowForEvents,
} from "./timeline.ts"

describe("timelineHours", () => {
  it("covers 08:00 through 20:00", () => {
    const hours = timelineHours()
    assert.equal(hours[0], 8)
    assert.equal(hours.at(-1), 20)
    assert.equal(hours.length, 13)
    assert.equal(timelineHeight(60), 780)
  })
})

describe("eventBlockMetrics", () => {
  it("places a 09:30-10:30 block one and a half hours from 08:00", () => {
    const metrics = eventBlockMetrics(
      "2026-08-19T09:30:00",
      "2026-08-19T10:30:00",
      60,
    )
    assert.equal(metrics?.top, 90)
    assert.equal(metrics?.height, 60)
  })

  it("keeps a minimum height for short events", () => {
    const metrics = eventBlockMetrics(
      "2026-08-19T12:30:00",
      "2026-08-19T12:30:00",
      DAY_HOUR_HEIGHT,
    )
    assert.ok(metrics && metrics.height >= 22)
  })

  it("clips a 07:00-09:00 event to the 08:00 start", () => {
    const day = new Date(2026, 7, 19)
    const metrics = eventBlockMetricsOnDay(
      "2026-08-19T07:00:00",
      "2026-08-19T09:00:00",
      day,
      60,
    )
    assert.equal(metrics?.top, 0)
    assert.equal(metrics?.height, 60)
  })

  it("clips an overnight event into the next morning lane", () => {
    const day = new Date(2026, 7, 20)
    const metrics = eventBlockMetricsOnDay(
      "2026-08-19T22:00:00",
      "2026-08-20T09:00:00",
      day,
      60,
    )
    assert.equal(metrics?.top, 0)
    assert.equal(metrics?.height, 60)
  })

  it("clips a 20:00-23:00 event at 21:00", () => {
    const day = new Date(2026, 7, 19)
    const metrics = eventBlockMetricsOnDay(
      "2026-08-19T20:00:00",
      "2026-08-19T23:00:00",
      day,
      60,
    )
    assert.equal(metrics?.top, 720)
    assert.equal(metrics?.height, 60)
  })

  it("does not extend a late short event past 21:00", () => {
    const day = new Date(2026, 7, 19)
    const metrics = eventBlockMetricsOnDay(
      "2026-08-19T20:50:00",
      "2026-08-19T21:00:00",
      day,
      60,
    )
    assert.equal(metrics?.top, 770)
    assert.equal(metrics?.height, 10)
  })

  it("places a 06:00-22:00 event as one connected block in an expanded window", () => {
    const day = new Date(2026, 7, 19)
    const window = timelineWindowForEvents(
      [{ start_at: "2026-08-19T06:00:00", end_at: "2026-08-19T22:00:00" }],
      [day],
    )
    assert.equal(window.startHour, 6)
    assert.equal(window.startHour + window.hourCount, 22)
    const metrics = eventBlockMetricsOnDay(
      "2026-08-19T06:00:00",
      "2026-08-19T22:00:00",
      day,
      60,
      window,
    )
    assert.equal(metrics?.top, 0)
    assert.equal(metrics?.height, 960)
  })
})

describe("outside timeline", () => {
  it("treats 07:00-07:30 as before the default lane", () => {
    const day = new Date(2026, 7, 19)
    assert.equal(isEventBeforeTimeline("2026-08-19T07:00:00", "2026-08-19T07:30:00", day), true)
    assert.equal(isEventAfterTimeline("2026-08-19T07:00:00", "2026-08-19T07:30:00", day), false)
  })

  it("treats 22:00-23:00 as after the default lane", () => {
    const day = new Date(2026, 7, 19)
    assert.equal(isEventAfterTimeline("2026-08-19T22:00:00", "2026-08-19T23:00:00", day), true)
    assert.equal(isEventBeforeTimeline("2026-08-19T22:00:00", "2026-08-19T23:00:00", day), false)
  })

  it("keeps a spanning 06:00-22:00 event inside an expanded window", () => {
    const day = new Date(2026, 7, 19)
    const window = timelineWindowForEvents(
      [{ start_at: "2026-08-19T06:00:00", end_at: "2026-08-19T22:00:00" }],
      [day],
    )
    const metrics = eventBlockMetricsOnDay(
      "2026-08-19T06:00:00",
      "2026-08-19T22:00:00",
      day,
      60,
      window,
    )
    assert.ok(metrics)
    assert.equal(isEventBeforeTimeline("2026-08-19T06:00:00", "2026-08-19T22:00:00", day), false)
    assert.equal(isEventAfterTimeline("2026-08-19T06:00:00", "2026-08-19T22:00:00", day), false)
  })
})

describe("timelineWindowForEvents", () => {
  it("keeps 08:00-21:00 when every event fits", () => {
    const day = new Date(2026, 7, 19)
    const window = timelineWindowForEvents(
      [{ start_at: "2026-08-19T09:00:00", end_at: "2026-08-19T10:00:00" }],
      [day],
    )
    assert.deepEqual(window, { startHour: 8, hourCount: 13 })
  })

  it("expands overnight continuation onto both days", () => {
    const start = new Date(2026, 7, 19)
    const next = new Date(2026, 7, 20)
    const items = [{ start_at: "2026-08-19T22:00:00", end_at: "2026-08-20T01:00:00" }]
    const first = timelineWindowForEvents(items, [start])
    const second = timelineWindowForEvents(items, [next])
    assert.equal(first.startHour + first.hourCount, 24)
    assert.equal(second.startHour, 0)
  })
})

describe("eventClockLabelOnDay", () => {
  it("keeps the start time when the event begins that day", () => {
    const day = new Date(2026, 7, 19)
    assert.equal(eventClockLabelOnDay("2026-08-19T22:00:00", "2026-08-20T01:00:00", day), "22:00")
  })

  it("labels the next-morning slice instead of 22:00", () => {
    const day = new Date(2026, 7, 20)
    assert.equal(
      eventClockLabelOnDay("2026-08-19T22:00:00", "2026-08-20T01:00:00", day),
      "00:00–01:00",
    )
  })
})

describe("week spanning", () => {
  it("marks an overnight event as continuing across midnight", () => {
    const startDay = new Date(2026, 7, 19)
    const nextDay = new Date(2026, 7, 20)
    assert.equal(eventContinuesToNextDay("2026-08-19T22:00:00", "2026-08-20T01:00:00", startDay), true)
    assert.equal(eventContinuesFromPreviousDay("2026-08-19T22:00:00", nextDay), true)
    assert.equal(eventContinuesFromPreviousDay("2026-08-19T22:00:00", startDay), false)
    assert.equal(eventContinuesToNextDay("2026-08-19T09:00:00", "2026-08-19T10:00:00", startDay), false)
  })

  it("bleeds a continuing block into the previous column", () => {
    const isolated = eventBlockLanePosition(0, 1, false, false)
    const toNext = eventBlockLanePosition(0, 1, false, true)
    const fromPrev = eventBlockLanePosition(0, 1, true, false)
    const joining = eventBlockLanePosition(0, 1, true, true)
    assert.equal(isolated.left, "calc(0% + 4px)")
    assert.equal(isolated.width, "calc(100% - 8px)")
    assert.equal(toNext.left, "calc(0% + 4px)")
    assert.equal(toNext.width, "calc(100% - 4px)")
    assert.equal(fromPrev.left, "calc(0% + -1px)")
    assert.equal(fromPrev.width, "calc(100% - 3px)")
    assert.equal(joining.left, "calc(0% + -1px)")
    assert.equal(joining.width, "calc(100% + 1px)")
  })
})

describe("packTimelineColumns", () => {
  it("places overlapping events in adjacent columns", () => {
    const packed = packTimelineColumns([
      { id: "a", start: 9, end: 11 },
      { id: "b", start: 10, end: 12 },
    ])
    const byId = Object.fromEntries(packed.map((item) => [item.id, item]))
    assert.equal(byId.a.column !== byId.b.column, true)
    assert.equal(byId.a.columns, 2)
    assert.equal(byId.b.columns, 2)
  })

  it("keeps sequential events full width", () => {
    const packed = packTimelineColumns([
      { id: "a", start: 9, end: 10 },
      { id: "b", start: 10, end: 11 },
    ])
    assert.deepEqual(
      packed.map((item) => item.columns),
      [1, 1],
    )
  })

  it("uses the cluster width for transitively overlapping events", () => {
    const packed = packTimelineColumns([
      { id: "a", start: 0, end: 10 },
      { id: "b", start: 0, end: 2 },
      { id: "c", start: 6, end: 8 },
      { id: "d", start: 6, end: 8 },
    ])
    const byId = Object.fromEntries(packed.map((item) => [item.id, item]))
    assert.equal(byId.b.columns, 3)
    assert.equal(byId.a.columns, 3)
    assert.equal(byId.c.columns, 3)
    assert.equal(byId.d.columns, 3)
  })
})

describe("capColumnHeights", () => {
  it("stops a short block from covering the next event in the same column", () => {
    const capped = capColumnHeights(
      [
        { id: "a", column: 0, top: 60, height: 22 },
        { id: "b", column: 0, top: 70, height: 22 },
      ],
      780,
    )
    const byId = Object.fromEntries(capped.map((item) => [item.id, item]))
    assert.equal(byId.a.height, 9)
    assert.equal(byId.b.height, 22)
  })
})

describe("nowIndicatorTop", () => {
  it("returns null outside the visible range", () => {
    assert.equal(nowIndicatorTop(60, new Date(2026, 7, 19, 7, 0, 0)), null)
    assert.equal(nowIndicatorTop(60, new Date(2026, 7, 19, 22, 0, 0)), null)
  })

  it("places 10:00 two hours below 08:00", () => {
    assert.equal(nowIndicatorTop(60, new Date(2026, 7, 19, 10, 0, 0)), 120)
  })
})
