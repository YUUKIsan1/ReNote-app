import assert from "node:assert/strict"
import { test } from "node:test"
import { timelineWindow, shiftTimeline, mondayOf, isOverdue, projectSpan, concentrationCounts, visibleTimelineTasks, mobileTimelineGroups, mobileProjectTrack, changeDeadlineDate, shiftDeadline } from "./timeline.ts"

const date = (key: string) => new Date(`${key}T12:00:00`)
const task = (id: string, scheduled_at: string | null, status = "pending") => ({ id, project_id: "1", title: id, scheduled_at, status, approved_at: null })
const key = (d: Date) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`

test("windows use Monday for two weeks and calendar month boundaries, with reversible navigation", () => {
  for (const [range, start, end] of [["2w","2026-12-21","2027-01-04"],["1m","2026-12-01","2027-01-01"],["3m","2026-12-01","2027-03-01"]] as const) {
    const window = timelineWindow(date("2026-12-27"), range)
    assert.equal(key(window.start),start); assert.equal(key(window.end),end)
    const next = shiftTimeline(window.start,range,1)
    assert.equal(key(next),end)
    assert.equal(key(shiftTimeline(next,range,-1)),start)
  }
  assert.equal(key(timelineWindow(date("2028-02-29"),"1m").end),"2028-03-01")
  assert.equal(key(mondayOf(date("2027-01-03"))),"2026-12-28")
})

test("overdue compares local dates, approved Tasks are never overdue, hidden completions do not count", () => {
  const tasks = [task("1","2026-12-26T12:00:00"), task("2","2026-12-27T00:01:00"), task("3","2026-12-26T12:00:00","approved"),task("4",null)]
  assert.equal(isOverdue(tasks[0],date("2026-12-27")),true)
  assert.equal(isOverdue(tasks[1],date("2026-12-27")),false)
  assert.equal(isOverdue(tasks[2],date("2026-12-27")),false)
  assert.equal(isOverdue(tasks[3],date("2026-12-27")),false)
  assert.deepEqual(visibleTimelineTasks(tasks,["1"],false).map(t=>t.id),["1","2","4"])
  assert.equal(visibleTimelineTasks(tasks,["1"],true).length,4)
  assert.equal(visibleTimelineTasks(tasks,["other"],true).length,0)
  assert.deepEqual(projectSpan(tasks),{ start:"2026-12-26",end:"2026-12-27" })
  assert.equal(projectSpan([task("1",null)]),null)
})

test("concentration counts only incomplete dated Tasks across Projects", () => {
  const tasks = [task("1","2026-12-28T09:00:00"),{...task("2","2026-12-28T14:00:00"),project_id:"2"},task("3","2026-12-28T23:00:00"),task("4","2026-12-28T11:00:00","approved"),task("5",null)]
  assert.deepEqual([...concentrationCounts(tasks)],[["2026-12-28",3]])
})

test("mobile groups put overdue first, sort within Monday-based weeks, retain later Tasks and exclude unscheduled", () => {
  const tasks=[task("later","2027-02-01T09:00:00"),task("second","2026-12-30T09:00:00"),task("first","2026-12-28T09:00:00"),task("late","2026-12-20T09:00:00"),task("none",null),task("today","2026-12-27T18:00:00")]
  const groups=mobileTimelineGroups(tasks,timelineWindow(date("2026-12-27"),"2w"),date("2026-12-27"))
  assert.deepEqual(groups.map(g=>g.label),["期限切れ","今週","来週","それ以降"])
  assert.deepEqual(groups.map(g=>g.tasks.map(t=>t.id)),[["late"],["today"],["first","second"],["later"]])
  const future=mobileTimelineGroups(tasks,timelineWindow(date("2027-01-04"),"2w"),date("2026-12-27"))
  assert.ok(future.some(g=>g.label==="表示期間より前"))
})

test("date edits and shortcuts preserve local time including seconds, null starts at local midnight", () => {
  const original=new Date(2026,11,31,16,45,12,123).toISOString()
  for(const [days,expected] of [[1,"2027-01-01"],[7,"2027-01-07"]] as const){
    const result=new Date(shiftDeadline(original,days,date("2026-12-27")))
    assert.equal(key(result),expected); assert.equal(result.getHours(),16); assert.equal(result.getMinutes(),45); assert.equal(result.getSeconds(),12); assert.equal(result.getMilliseconds(),123)
  }
  const result=new Date(changeDeadlineDate(null,"2027-01-03"))
  assert.equal(result.getHours(),0); assert.equal(key(result),"2027-01-03")
  assert.equal(changeDeadlineDate(original,""),"")
  assert.throws(()=>changeDeadlineDate(original,"2027-02-30"))
})

test("mobile tracks clip the first and last deadline to the axis and merge same-day markers", () => {
  const days = timelineWindow(date("2026-12-28"), "2w").days.map(key)
  const dated = [task("a", "2026-12-30T23:30:00"), task("b", "2027-01-02T08:00:00", "approved")]
  const track = mobileProjectTrack([...dated, task("c", "2026-12-30T10:00:00", "approved"),task("d", null)], days)
  assert.deepEqual(track.span, { start: "2026-12-30", end: "2027-01-02" })
  assert.deepEqual(track.bar, { start: 2, end: 6 })
  assert.deepEqual(track.markers, [{ index: 2, completed: false }, { index: 5, completed: true }])
  const early = task("e", "2026-12-01T10:00:00")
  const later = task("f", "2027-02-01T16:00:00")
  assert.deepEqual(mobileProjectTrack([dated[0]], days).bar, { start: 2, end: 3 })
  assert.deepEqual(mobileProjectTrack([early, later], days).bar, { start: 0, end: 14 })
  assert.equal(mobileProjectTrack([early], days).bar, null)
  assert.equal(mobileProjectTrack([later], days).bar, null)
  assert.equal(mobileProjectTrack([task("none",null)], days).span, null)
})
