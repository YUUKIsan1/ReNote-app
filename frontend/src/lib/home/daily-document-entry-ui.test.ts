import assert from "node:assert/strict"
import { register } from "node:module"
import { after, before, describe, it } from "node:test"
import type { ReactElement } from "react"

type Entry = {
  id: string
  entry_date: string
  mode: "inner"
  title: string
  body: string
  created_at: string
  updated_at: string
}

type Harness = {
  entries: Entry[]
  reviews: { period: string; from: string }[]
  documents: { owner: string; input: { title: string; document_type: string; excerpt: string } }[]
  showActivity: boolean
  reviewFailed: boolean
  pushed: string[]
  createGate: Promise<void> | null
  updateGate: Promise<void> | null
  deleteGate: Promise<void> | null
}

declare global {
  var __journalTest: Harness
}

function resetHarness(entries: Entry[] = []) {
  globalThis.__journalTest = {
    entries,
    pushed: [], reviews: [], documents: [], showActivity: false, reviewFailed: false,
    createGate: null,
    updateGate: null,
    deleteGate: null,
  }
}

const savedEntry: Entry = {
  id: "saved",
  entry_date: "2026-10-18",
  mode: "inner",
  title: "保存済み",
  body: "保存済みの本文",
  created_at: "2026-10-18T00:30:00.000Z",
  updated_at: "2026-10-18T00:30:00.000Z",
}

let createElement: (...args: never[]) => ReactElement
let act: (typeof import("react"))["act"]
let createRoot: (typeof import("react-dom/client"))["createRoot"]
let JournalClient: (props: { initialDate?: string }) => ReactElement
let JournalReminderProvider: (props: { children: ReactElement; active: boolean; userId: string | null }) => ReactElement
let ConfirmDialogProvider: (props: { children: ReactElement }) => ReactElement
let domWindow: { happyDOM: { close: () => Promise<void> }; Event: typeof Event }

function field(placeholder: string) {
  const element = document.querySelector(`[placeholder="${placeholder}"]`)
  assert.ok(element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement)
  return element
}

async function settle() {
  for (let i = 0; i < 8; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
  }
}

function setNativeValue(element: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value")?.set
  setter?.call(element, value)
  element.dispatchEvent(new domWindow.Event("input", { bubbles: true }))
}

async function mount(entries: Entry[] = [], initialDate?: string) {
  resetHarness(entries)
  const container = document.createElement("div")
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => {
    root.render(
      createElement(
        JournalReminderProvider,
        { active: false, userId: null },
        createElement(ConfirmDialogProvider, null, createElement(JournalClient, { initialDate })),
      ),
    )
  })
  await settle()
  return async function unmount() {
    await act(() => {
      root.unmount()
    })
    container.remove()
  }
}

async function press(button: HTMLButtonElement) {
  await act(async () => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }))
    await Promise.resolve()
  })
}

describe("journal entries and weekly review", () => {
  before(async () => {
    resetHarness()
    await register("./journal-entry-loader.mjs", import.meta.url)
    const { Window } = await import("happy-dom")
    const window = new Window({ url: "http://localhost/journal", width: 375, height: 812 })
    domWindow = window
    const globals = {
      window,
      document: window.document,
      navigator: window.navigator,
      HTMLElement: window.HTMLElement,
      HTMLButtonElement: window.HTMLButtonElement,
      HTMLInputElement: window.HTMLInputElement,
      HTMLTextAreaElement: window.HTMLTextAreaElement,
      Element: window.Element,
      Node: window.Node,
      DocumentFragment: window.DocumentFragment,
      MutationObserver: window.MutationObserver,
      Event: window.Event,
      KeyboardEvent: window.KeyboardEvent,
      MouseEvent: window.MouseEvent,
      getComputedStyle: window.getComputedStyle.bind(window),
      requestAnimationFrame: window.requestAnimationFrame.bind(window),
      cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
      IS_REACT_ACT_ENVIRONMENT: true,
      NodeFilter: window.NodeFilter,
      SVGElement: window.SVGElement,
      HTMLDialogElement: window.HTMLDialogElement,
      DOMRect: window.DOMRect,
      Range: window.Range,
      ResizeObserver: window.ResizeObserver,
      IntersectionObserver: window.IntersectionObserver,
    }
    for (const [name, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
    }

    const react = await import("react")
    createElement = react.createElement as never
    act = react.act
    createRoot = (await import("react-dom/client")).createRoot
    JournalClient = (await import("../../components/journal/JournalClient.tsx")).JournalClient
    JournalReminderProvider = (await import("../../components/journal/JournalReminderProvider.tsx")).JournalReminderProvider
    ConfirmDialogProvider = (await import("../../components/common/ConfirmDialogProvider.tsx")).ConfirmDialogProvider
  })

  after(async () => {
    await domWindow?.happyDOM.close()
  })

  function tab(label: string) {
    const button = Array.from(document.querySelectorAll('[role="tab"]')).find(item => item.textContent === label)
    assert.ok(button instanceof HTMLButtonElement)
    return button
  }

  it("日付の上の2タブで書きかけの記録を保ったままふりかえりと往復する", async () => {
    const unmount = await mount([], "2026-12-15")
    try {
      assert.ok(!document.querySelector('a[href^="/calendar"]'))
      assert.doesNotMatch(document.body.textContent ?? "", /スケジュール/)
      const list = document.querySelector('[role="tablist"][aria-label="ジャーナル表示"]')
      assert.ok(list)
      assert.deepEqual(Array.from(list.querySelectorAll('[role="tab"]'), el => el.textContent), ["書く", "ふりかえり"])
      assert.equal(document.querySelectorAll('[aria-label="ジャーナル表示"]').length, 1)
      assert.ok(list.compareDocumentPosition(document.querySelector("h1")!) & Node.DOCUMENT_POSITION_FOLLOWING)
      const write = tab("書く")
      const review = tab("ふりかえり")
      assert.equal(write.getAttribute("aria-selected"), "true")
      const heading = document.querySelector("h1")?.textContent
      await act(async () => setNativeValue(field("今日の気づきや考えを、ここに残す"), "下書き"))
      await press(review)
      await settle()
      assert.equal(review.getAttribute("aria-selected"), "true")
      assert.match(document.body.textContent ?? "", /今週の記録/)
      assert.match(document.querySelector("h1")?.textContent ?? "", /月.*日.*月.*日/)
      assert.ok(!document.querySelector('[role="alertdialog"]'))
      await press(write)
      assert.equal(document.querySelector("h1")?.textContent, heading)
      assert.equal(field("今日の気づきや考えを、ここに残す").value, "下書き")
      assert.deepEqual(globalThis.__journalTest.pushed, [])
    } finally {
      await unmount()
    }
  })

  it("左右キーとHome・Endでジャーナルのタブとフォーカスを切り替える", async () => {
    const unmount = await mount()
    try {
      tab("書く").focus()
      for (const [key, label] of [["ArrowRight", "ふりかえり"], ["ArrowLeft", "書く"], ["End", "ふりかえり"], ["Home", "書く"]]) {
        await act(async () => {
          document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }))
        })
        const selected = tab(label)
        assert.ok(document.activeElement === selected)
        assert.equal(selected.tabIndex, 0)
        assert.equal(selected.getAttribute("aria-selected"), "true")
        assert.equal(document.getElementById(selected.getAttribute("aria-controls")!)?.getAttribute("aria-labelledby"), selected.id)
      }
    } finally {
      await unmount()
    }
  })

  it("新規下書きは日付別に保持し、保存した日だけクリアする", async () => {
    const unmount = await mount([], "2026-10-18")
    const title = () => field("ひとこと（任意）")
    const body = () => field("今日の気づきや考えを、ここに残す")
    async function move(label: string) {
      await press(document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!)
      await settle()
      assert.ok(!document.querySelector('[role="alertdialog"]'))
    }
    try {
      await act(async () => setNativeValue(title(), "18日"))
      await act(async () => setNativeValue(body(), "書きかけ"))
      await move("次の日")
      assert.deepEqual([title().value, body().value], ["", ""])
      await act(async () => setNativeValue(body(), "19日の記録"))
      await move("前の日")
      assert.deepEqual([title().value, body().value], ["18日", "書きかけ"])
      await move("次の日")
      assert.equal(body().value, "19日の記録")
      await press(Array.from(document.querySelectorAll("button")).find(b => b.textContent === "記録する")!)
      await settle()
      assert.equal(globalThis.__journalTest.entries[0].entry_date, "2026-10-19")
      await move("前の日")
      assert.deepEqual([title().value, body().value], ["18日", "書きかけ"])
      await move("次の日")
      assert.equal(body().value, "")
    } finally {
      await unmount()
    }
  })

  it("週と月を移動し、表示中の集計から二重タップでも下書きを1件だけ作る", async () => {
    const unmount = await mount()
    const state = globalThis.__journalTest
    state.showActivity = true
    const click = async (label: string) => {
      const button = Array.from(document.querySelectorAll("button")).find(el => el.textContent === label || el.getAttribute("aria-label") === label)
      assert.ok(button, label)
      await press(button)
      await settle()
    }
    try {
      await click("ふりかえり")
      const current = state.reviews.at(-1)!
      assert.equal(current.period, "week")
      assert.equal(new Date(current.from).getUTCDay(), 1)
      await click("前の週")
      assert.equal(Date.parse(current.from) - Date.parse(state.reviews.at(-1)!.from), 7 * 86400000)
      await click("今週へ")
      assert.deepEqual(state.reviews.at(-1), current)
      await click("月次")
      const month = state.reviews.at(-1)!
      assert.equal(month.period, "month")
      assert.match(month.from, /-01$/)
      assert.ok(document.querySelectorAll('[aria-label="月の記録状況"] button').length >= 28)
      await click("前の月")
      assert.ok(state.reviews.at(-1)!.from < month.from)
      await click("今月へ")
      assert.deepEqual(state.reviews.at(-1), month)
      await click("前の月")
      const previous = state.reviews.at(-1)!
      assert.match(document.body.textContent ?? "", /1h 30m/)
      assert.match(document.body.textContent ?? "", /来週の目標/)
      const create = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.includes("ふりかえりを Document にする"))
      assert.ok(create)
      let finish!: () => void
      state.createGate = new Promise(resolve => { finish = resolve })
      await act(async () => { create.click(); create.click() })
      assert.equal(state.documents.length, 1)
      assert.equal(create.disabled, true)
      const { input, owner } = state.documents[0]
      assert.equal(owner, "journal-reader")
      assert.equal(input.document_type, "review")
      assert.ok(input.title.includes(previous.from.slice(0, 7)))
      assert.match(input.excerpt, /Sample.*Example task.*Heading/s)
      assert.doesNotMatch(input.excerpt, /Private journal body/)
      assert.deepEqual(state.pushed, [])
      await act(async () => finish())
      assert.deepEqual(state.pushed, ["/documents/42/edit"])
    } finally {
      await unmount()
    }
  })

  it("ふりかえりの再取得が成功すると空の月・週にも戻れる", async () => {
    const unmount = await mount()
    try {
      globalThis.__journalTest.reviewFailed = true
      await press(tab("ふりかえり"))
      await settle()
      assert.ok(document.querySelector('[role="alert"]'))
      globalThis.__journalTest.reviewFailed = false
      const retry = Array.from(document.querySelectorAll("button")).find(button => button.textContent?.includes("もう一度試す"))
      assert.ok(retry)
      await press(retry)
      await settle()
      assert.match(document.body.textContent ?? "", /今週の記録はまだありません/)
    } finally {
      await unmount()
    }
  })

  it("ふりかえりの記録を開く操作は処理中だけ無効になる", async () => {
    const { JournalWeeklyReview } = await import("../../components/journal/JournalWeeklyReview.tsx")
    resetHarness()
    const container = document.body.appendChild(document.createElement("div"))
    const root = createRoot(container)
    const referenceDate = new Date(2026, 9, 18)
    let selections = 0
    async function render(dateSelectionDisabled: boolean) {
      await act(async () => root.render(createElement(JournalWeeklyReview, {
        today: referenceDate, dateSelectionDisabled,
        reminder: { enabled: false, time: "09:00" }, reminderMessage: null,
        onSelectDate: () => { selections++ }, onToggleReminder: () => {}, onReminderTimeChange: () => {},
      })))
      await settle()
    }
    try {
      await render(true)
      const days = Array.from(document.querySelectorAll<HTMLButtonElement>('[aria-label="週の記録状況"] button'))
      assert.equal(days.length, 7)
      const today = Array.from(document.querySelectorAll("button")).find(b => b.textContent === "今日の気づきを書く")
      assert.ok(today)
      for (const button of [...days, today]) {
        assert.equal(button.disabled, true)
        button.click()
      }
      assert.equal(selections, 0)
      await render(false)
      assert.ok([...days, today].every(button => !button.disabled))
      today.click()
      assert.equal(selections, 1)
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })

  it("ふりかえりから別の日を開くときだけ未保存の編集を確認する", async () => {
    const unmount = await mount([savedEntry], "2026-10-18")
    try {
      await press(document.querySelector<HTMLButtonElement>('button[aria-label="編集"]')!)
      const editor = document.querySelector("textarea[aria-label='記録の本文']")
      assert.ok(editor instanceof HTMLTextAreaElement)
      await act(async () => setNativeValue(editor, "変更中の記録"))
      await press(tab("ふりかえり"))
      await settle()
      assert.ok(!document.querySelector('[role="alertdialog"]'))
      const day = document.querySelector<HTMLButtonElement>('[aria-label="週の記録状況"] button:nth-child(2)')!
      await press(day)
      await settle()
      assert.match(document.body.textContent ?? "", /未保存の変更を破棄しますか/)
      const dialogAction = (label: string) => {
        const button = Array.from(document.querySelectorAll('[role="alertdialog"] button')).find(item => item.textContent === label)
        assert.ok(button instanceof HTMLButtonElement)
        return button
      }
      await press(dialogAction("キャンセル"))
      await settle()
      await press(tab("書く"))
      assert.equal(document.querySelector<HTMLTextAreaElement>("textarea[aria-label='記録の本文']")?.value, "変更中の記録")
      await press(document.querySelector<HTMLButtonElement>('button[aria-label="次の日"]')!)
      await settle()
      await press(dialogAction("破棄して移動"))
      await settle()
      assert.match(document.querySelector("h1")?.textContent ?? "", /10月19日/)
      assert.ok(!document.querySelector("textarea[aria-label='記録の本文']"))
    } finally {
      await unmount()
    }
  })

  it("編集内容を元に戻してから日付を移動すると確認しない", async () => {
    const unmount = await mount([savedEntry], "2026-10-18")
    try {
      await press(document.querySelector<HTMLButtonElement>('button[aria-label="編集"]')!)
      const editor = document.querySelector("textarea[aria-label='記録の本文']")
      assert.ok(editor instanceof HTMLTextAreaElement)
      await act(async () => setNativeValue(editor, "変更中"))
      await act(async () => setNativeValue(editor, savedEntry.body))
      await press(document.querySelector<HTMLButtonElement>('button[aria-label="前の日"]')!)
      await settle()
      assert.ok(!document.querySelector('[role="alertdialog"]'))
      assert.match(document.querySelector("h1")?.textContent ?? "", /10月17日/)
    } finally {
      await unmount()
    }
  })

  it("keeps today's entries in the journal without a document conversion action", async () => {
    const unmount = await mount()
    try {
      const save = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "記録する")
      assert.ok(save)
      const assertJournalOnly = () => {
        const records = save.closest("section")?.nextElementSibling
        assert.equal(records?.querySelector("h2")?.textContent?.trim(), "この日の記録")
        assert.doesNotMatch(document.body.textContent ?? "", /(?:ドキュメント|Document)にする/)
        assert.equal(document.querySelector('a[href^="/documents"]'), null)
      }
      assertJournalOnly()
      const title = field("ひとこと（任意）")
      const body = field("今日の気づきや考えを、ここに残す")
      await act(async () => {
        setNativeValue(title, "朝の振り返り")
        setNativeValue(body, "予定を整理した")
      })
      await press(save)
      await settle()
      assert.equal(globalThis.__journalTest.entries.length, 1)
      const [entry] = globalThis.__journalTest.entries
      assert.equal(entry.title, "朝の振り返り")
      assert.equal(entry.body, "予定を整理した")
      assert.equal(title.value, "")
      assert.equal(body.value, "")
      assert.match(document.body.textContent ?? "", /予定を整理した/)
      assert.deepEqual(globalThis.__journalTest.pushed, [])
      assertJournalOnly()
    } finally {
      await unmount()
    }
  })

  it("does not leave while a new entry or an edit is still saving", async () => {
    const unmount = await mount([savedEntry])
    let releaseCreate: () => void = () => {}
    globalThis.__journalTest.createGate = new Promise((resolve) => {
      releaseCreate = resolve
    })
    const composer = field("今日の気づきや考えを、ここに残す")
    await act(async () => {
      setNativeValue(composer, "保存中の文章")
    })
    const save = Array.from(document.querySelectorAll("button")).find((entry) => entry.textContent === "記録する")
    assert.ok(save instanceof HTMLButtonElement)
    await press(save)
    const review = tab("ふりかえり")
    await act(async () => review.click())
    assert.equal(review.disabled, true)
    assert.match(document.body.textContent ?? "", /記録を保存しています/)
    assert.equal(save.disabled, true)
    assert.equal(composer.value, "保存中の文章")
    assert.deepEqual(globalThis.__journalTest.pushed, [])

    releaseCreate()
    await settle()
    assert.equal(composer.value, "")
    assert.equal(review.disabled, false)
    assert.match(document.body.textContent ?? "", /保存中の文章/)

    let releaseUpdate: () => void = () => {}
    globalThis.__journalTest.updateGate = new Promise((resolve) => {
      releaseUpdate = resolve
    })
    const edit = document.querySelector("button[aria-label='編集']")
    assert.ok(edit instanceof HTMLButtonElement)
    await press(edit)
    const editor = document.querySelector("textarea[aria-label='記録の本文']")
    assert.ok(editor instanceof HTMLTextAreaElement)
    await act(async () => {
      setNativeValue(editor, "更新中の本文")
    })
    const update = Array.from(document.querySelectorAll("button")).find((entry) => entry.textContent?.includes("保存"))
    assert.ok(update instanceof HTMLButtonElement)
    await press(update)
    await act(async () => review.click())
    assert.equal(review.disabled, true)
    assert.match(document.body.textContent ?? "", /記録を更新しています/)
    assert.deepEqual(globalThis.__journalTest.pushed, [])
    assert.equal(update.disabled, true)
    assert.equal(editor.value, "更新中の本文")

    releaseUpdate()
    await settle()
    assert.equal(review.disabled, false)
    assert.equal(document.querySelector("textarea[aria-label='記録の本文']"), null)
    assert.match(document.body.textContent ?? "", /更新中の本文/)
    await unmount()
  })

  it("explains why navigation is blocked during deletion and re-enables it on completion", async () => {
    const unmount = await mount([savedEntry])
    let finish!: () => void
    globalThis.__journalTest.deleteGate = new Promise(resolve => { finish = resolve })
    try {
      const remove = document.querySelector("button[aria-label='削除']")
      assert.ok(remove instanceof HTMLButtonElement)
      await press(remove)
      await settle()
      const confirm = Array.from(document.querySelectorAll("button")).find(button => button.textContent === "削除する")
      assert.ok(confirm)
      await press(confirm)
      await settle()
      const review = tab("ふりかえり")
      assert.match(document.body.textContent ?? "", /記録を削除しています/)
      assert.equal(review.disabled, true)
      await act(async () => review.click())
      assert.deepEqual(globalThis.__journalTest.pushed, [])
      finish()
      await settle()
      assert.equal(review.disabled, false)
      await act(async () => review.click())
      assert.equal(review.getAttribute("aria-selected"), "true")
    } finally {
      finish()
      await unmount()
    }
  })
})
