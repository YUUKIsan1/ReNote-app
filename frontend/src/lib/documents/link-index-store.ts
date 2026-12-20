/**
 * （review）: wiki リンク索引を「今ログインしている本人」に結び付ける。
 * - アカウント切替・サインアウトで、表示中の索引をすぐ捨てる。
 * - 取得は開始時のアカウントに固定し、応答が返ったときにアカウントと世代が今と一致する場合だけ使う。
 * React に依存しない（テストしやすいように hook から分けている）。
 */
export type LinkIndexState<T> = { ownerId: string; entries: T[] } | null

export type LinkIndexStoreDeps<T> = {
  readOwner: () => Promise<string | null>
  fetchForOwner: (ownerId: string) => Promise<T[]>
  onChange: (state: LinkIndexState<T>) => void
}

export function createLinkIndexStore<T>(deps: LinkIndexStoreDeps<T>) {
  let generation = 0
  let owner: string | null | undefined
  let state: LinkIndexState<T> = null
  let disposed = false
  // 認証イベント（setOwner）を受けた回数。start() の初回確認より新しいイベントがあれば初回結果を捨てる。
  let ownerEpoch = 0

  const set = (next: LinkIndexState<T>) => {
    state = next
    if (!disposed) deps.onChange(next)
  }

  async function loadFor(ownerId: string | null) {
    const gen = ++generation
    if (!ownerId) return
    try {
      const entries = await deps.fetchForOwner(ownerId)
      if (disposed || gen !== generation || owner !== ownerId) return
      set({ ownerId, entries })
    } catch {
      // 取得できなければ未解決の表示のまま（前の人の索引は使わない）。
    }
  }

  function applyOwner(nextOwner: string | null) {
    if (disposed || owner === nextOwner) return
    owner = nextOwner
    if (state && state.ownerId !== nextOwner) set(null)
    void loadFor(nextOwner)
  }

  /** アカウントが変わった（またはサインアウトした）ときに呼ぶ。同じ人なら何もしない。 */
  function setOwner(nextOwner: string | null) {
    ownerEpoch += 1
    applyOwner(nextOwner)
  }

  return {
    async start() {
      const epoch = ownerEpoch
      const initialOwner = await deps.readOwner()
      // 確認待ちの間に認証イベントが届いた／破棄された場合、古い初回結果で巻き戻さない（review）。
      if (disposed || epoch !== ownerEpoch) return
      applyOwner(initialOwner)
    },
    setOwner,
    /** 今のアカウントの索引だけを返す。 */
    current(): LinkIndexState<T> {
      return state && state.ownerId === owner ? state : null
    },
    dispose() {
      disposed = true
      generation += 1
    },
  }
}
