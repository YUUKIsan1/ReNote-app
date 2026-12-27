'use client'

import Link from 'next/link'
import { useEffect, useState, type ReactNode } from 'react'
import { sheetCreateHref } from '@/lib/documents/document-create'
import { sheetAvailable } from '@/lib/documents/sheets'
import { readFreshBrowserSessionUserId } from '@/lib/api/client'
import { createSupabaseBrowserClient } from '@/lib/supabase/client'

/** Hide optional creation until the current account's Worker confirms readiness. */
export function SheetCreateLink({projectId,returnToProject=false,openImport=false,className,children}:{projectId?:string;returnToProject?:boolean;openImport?:boolean;className?:string;children:ReactNode}) {
  const [enabled,setEnabled]=useState(false)
  useEffect(()=>{
    let active=true,epoch=0,authChanged=false
    function check(owner:string|null) {
      const request=++epoch
      setEnabled(false)
      if(!owner)return
      void sheetAvailable(owner).then(value=>{
        if(active&&request===epoch)setEnabled(value)
      }).catch(()=>{/* Keep the normal page entry when readiness is unknown. */})
    }
    const {data}=createSupabaseBrowserClient().auth.onAuthStateChange((_event,session)=>{
      authChanged=true
      if(active)check(session?.user.id??null)
    })
    void readFreshBrowserSessionUserId().then(owner=>{
      if(active&&!authChanged)check(owner)
    }).catch(()=>{/* Unknown session cannot expose this optional entry. */})
    return()=>{active=false;epoch++;data.subscription.unsubscribe()}
  },[])
  if(!enabled)return null
  return <Link className={className} href={sheetCreateHref(projectId,returnToProject,openImport)}>{children}</Link>
}
