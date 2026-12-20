import { createClient } from "@supabase/supabase-js"
import { createSupabaseBrowserClient } from "@/lib/supabase/client"
import { requireSupabasePublicEnv } from "@/lib/supabase/env"
import { apiFetchForReauthenticatedBotOwner } from "@/lib/api/client"
import { withTimeout } from "@/lib/async/with-timeout"
export interface BotRegistrationAuthentication {
  post<T>(
    operation: "authorize" | "finish",
    body: unknown,
    signal: AbortSignal,
  ): Promise<T>
  dispose(): void
}
/** Independent, non-persisted session. Never signs in/out the user's normal browser session. */
export async function reauthenticateForBotRegistration(
  owner: string,
  password: string,
  signal: AbortSignal,
): Promise<BotRegistrationAuthentication> {
  signal.throwIfAborted()
  const { data, error } = await withTimeout(
    createSupabaseBrowserClient().auth.getUser(),
    8000,
  )
  signal.throwIfAborted()
  if (error || data.user?.id !== owner || !data.user.email)
    throw new Error("Account verification failed")
  const { url, anonKey } = requireSupabasePublicEnv()
  let cleaning = false,
    disposed = false
  const temporary = createClient(url, anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
      storageKey: `renote-bot-reauth-${crypto.randomUUID()}`,
    },
    global: {
      fetch: (input, init) =>
        fetch(input, {
          ...init,
          signal: cleaning
            ? AbortSignal.timeout(8000)
            : AbortSignal.any([signal, AbortSignal.timeout(15000)]),
        }),
    },
  })
  const dispose = () => {
    if (disposed) return
    disposed = true
    cleaning = true
    // Best-effort revocation of this temporary session only. No credentials are logged or retained.
    void temporary.auth.signOut({ scope: "local" }).catch(() => undefined)
  }
  try {
    const result = await temporary.auth.signInWithPassword({
      email: data.user.email,
      password,
    })
    signal.throwIfAborted()
    if (result.error || !result.data.session || result.data.user?.id !== owner)
      throw new Error("Password verification failed")
    const fresh = result.data.session
    return {
      post: async <T>(
        operation: "authorize" | "finish",
        body: unknown,
        currentSignal: AbortSignal,
      ) => {
        if (disposed) throw new Error("Registration ended")
        return apiFetchForReauthenticatedBotOwner<T>(
          `/api/v1/bot/passkeys/registration/${operation}`,
          owner,
          fresh,
          {
            method: "POST",
            body: JSON.stringify(body),
            signal: AbortSignal.any([
              currentSignal,
              AbortSignal.timeout(15000),
            ]),
          },
        )
      },
      dispose,
    }
  } catch {
    dispose()
    throw new Error("Password verification failed")
  }
}
