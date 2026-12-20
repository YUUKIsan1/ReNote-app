'use client'
import {useEffect,useState,type ReactNode} from 'react'
import Link from 'next/link'
import {createLoginPath} from '@/lib/auth/redirects'
import {createSupabaseBrowserClient} from '@/lib/supabase/client'
import {readFreshBrowserSessionUserId} from '@/lib/api/client'
export function SheetOwner({children}:{children:(owner:string)=>ReactNode}) {
 const [owner,setOwner]=useState<string|null>()
 useEffect(()=>{let active=true,changed=false;const {data}=createSupabaseBrowserClient().auth.onAuthStateChange((_event,session)=>{changed=true;if(active)setOwner(session?.user.id??null)});void readFreshBrowserSessionUserId().then(id=>{if(active&&!changed)setOwner(id)}).catch(()=>{if(active&&!changed)setOwner(null)});return()=>{active=false;data.subscription.unsubscribe()}},[])
 if(owner===undefined)return <p role="status" className="p-4 text-sm text-text-secondary">ログイン状態を確認しています…</p>
 if(!owner)return <div role="alert" className="space-y-2 p-4 text-sm text-text-secondary"><p>ログイン状態を確認できません。ログインし直してから開いてください。</p><Link className="inline-flex min-h-11 items-center rounded-md px-3 text-sm font-semibold text-brand hover:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40" href={createLoginPath(typeof window==='undefined'?'/dashboard':window.location.pathname+window.location.search)}>ログインする</Link></div>
 return children(owner)
}
