"use client"

import { ArrowDown, ArrowRight, Download, LockKeyhole, Menu, WifiOff, X } from "lucide-react"
import Link from "next/link"
import { useEffect, useRef, useState } from "react"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { PUBLIC_LEGAL_LINKS } from "@/lib/public-legal-links"
import { localeData, localeKey, sections, startHref, type Copy, type Locale } from "./locale-data"
import { Workspace } from "./Workspace"
import { Features, Story } from "./Sections"
import "./renote-landing.css"

function Brand() {
  return <a className="inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap text-base font-semibold tracking-tight min-[360px]:text-xl" href="#top">
    <ReNoteMark variant="pages" className="size-6 text-brand min-[360px]:size-7" />ReNote
  </a>
}

function Start({ t, compact = false }: { t: Copy; compact?: boolean }) {
  return <Link href={startHref} className={`inline-flex min-h-11 items-center justify-center gap-3 rounded-lg bg-brand font-semibold text-brand-foreground transition-colors hover:bg-brand-hover ${compact ? "px-2.5 text-xs sm:px-4 sm:text-sm" : "px-5 py-3 text-sm sm:px-6 sm:text-base"}`}>
    {t.start}{!compact && <ArrowRight size={17} aria-hidden />}
  </Link>
}

function Links({ t }: { t: Copy }) {
  return sections.map(id => <a className="flex min-h-11 items-center justify-center hover:text-text-primary" key={id} href={`#${id}`}>{t.nav[id]}</a>)
}

function Header({ locale, change }: { locale: Locale; change: (next: Locale) => void }) {
  const t = localeData[locale]
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  return (
    <header className="sticky top-0 z-50 border-b border-border-default bg-primary/85 backdrop-blur-xl"
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={e => {
        if (open && e.key === "Escape") {
          setOpen(false)
          toggle.current?.focus()
        }
      }}>
      <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between px-2 min-[360px]:px-3 sm:px-6 md:min-h-18">
        <Brand />
        <nav className="hidden gap-7 text-sm text-text-secondary lg:absolute lg:left-1/2 lg:flex lg:-translate-x-1/2"><Links t={t} /></nav>
        <div className="flex items-center gap-0.5 sm:gap-4">
          <button className="min-h-11 min-w-11 font-mono text-xs text-text-secondary hover:text-text-primary"
            aria-label={`${t.language} · ${locale === "ja" ? "English" : "日本語"}`}
            onClick={() => change(locale === "ja" ? "en" : "ja")}>
            <span className={locale === "ja" ? "text-brand" : ""}>JP</span>
            <span className="mx-0.5 sm:mx-1">/</span>
            <span className={locale === "en" ? "text-brand" : ""}>EN</span>
          </button>
          <Link href="/login" className="hidden min-h-11 items-center text-sm hover:text-brand sm:flex">{t.login}</Link>
          <Start compact t={t} />
          <button ref={toggle} className="grid size-11 place-items-center lg:hidden" aria-label={open ? t.close : t.menu}
            aria-controls="mobile-links" aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? <X /> : <Menu />}
          </button>
        </div>
      </div>
      <nav id="mobile-links" hidden={!open} className="absolute inset-x-0 top-full border-b border-border-default bg-secondary px-5 py-3 text-text-secondary lg:hidden"
        onClick={() => setOpen(false)}>
        <Links t={t} />
        <Link className="flex min-h-11 items-center justify-center text-brand sm:hidden" href="/login">{t.login}</Link>
      </nav>
    </header>
  )
}

function Hero({ t }: { t: Copy }) {
  const icons = [WifiOff, LockKeyhole, Download]
  return (
    <div className="lp-light relative isolate px-4 pt-14 text-center sm:pt-20">
      <p className="lp-caption flex items-center justify-center gap-2 sm:gap-3">
        <span className="h-px w-3 bg-brand/50 min-[360px]:w-7" />Quiet workspace for makers<span className="h-px w-3 bg-brand/50 min-[360px]:w-7" />
      </p>
      <h1 className="app-japanese-copy mt-5 text-[clamp(2.375rem,11vw,3rem)] sm:text-[clamp(2.5rem,6.1vw,5.25rem)] leading-[1.2] font-semibold tracking-tight text-balance">
        {t.hero[0]}<span className="block text-brand-light sm:inline">{t.hero[1]}</span>
      </h1>
      <p className="mx-auto mt-5 max-w-3xl text-sm leading-[1.9] text-balance text-text-secondary sm:text-lg">
        {t.intro.map(line => <span key={line} className="block">{line}</span>)}
      </p>
      <div className="mt-7 flex items-center justify-center gap-5 sm:gap-8">
        <Start t={t} />
        <a href="#features" className="inline-flex min-h-11 items-center gap-2 text-sm hover:text-brand">{t.explore}<ArrowDown size={15} aria-hidden /></a>
      </div>
      <ul className="mt-6 flex flex-wrap justify-center gap-x-4 gap-y-2 text-xs text-text-secondary sm:gap-x-7">
        {t.proofs.map((label, i) => {
          const Icon = icons[i]
          return <li key={label} className="inline-flex items-center gap-1.5"><Icon size={14} aria-hidden />{label}</li>
        })}
      </ul>
    </div>
  )
}

export function ReNoteLandingPage() {
  const [locale, setLocale] = useState<Locale>("ja")
  const t = localeData[locale]

  useEffect(() => {
    try {
      if (localStorage.getItem(localeKey) === "en") {
        const frame = requestAnimationFrame(() => setLocale("en"))
        return () => cancelAnimationFrame(frame)
      }
    } catch { /* The switch also works without persistent storage. */ }
  }, [])

  useEffect(() => {
    const previousLang = document.documentElement.lang
    const previousTitle = document.title
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]')
    const previousDescription = description?.content
    document.documentElement.lang = locale
    document.title = t.metadata.title
    if (description) description.content = t.metadata.description
    return () => {
      // Next.js may have already applied the destination's metadata.
      if (document.documentElement.lang === locale) document.documentElement.lang = previousLang
      if (document.title === t.metadata.title) document.title = previousTitle
      if (description?.content === t.metadata.description && previousDescription !== undefined) {
        description.content = previousDescription
      }
    }
  }, [locale, t.metadata])

  function change(next: Locale) {
    setLocale(next)
    try { localStorage.setItem(localeKey, next) } catch { /* Session only. */ }
  }

  return (
    <div id="top" className="lp bg-primary text-text-primary" lang={locale}>
      <Header locale={locale} change={change} />
      <main>
        <Hero t={t} />
        <div className="mx-auto max-w-6xl px-3 sm:px-6">
          <Workspace locale={locale} />
          <Features locale={locale} />
          <Story t={t} />
        </div>
        <section className="lp-light relative isolate border-y border-border-default px-4 py-20 text-center md:py-28">
          <h2 className="lp-heading">{t.closing}</h2>
          <div className="mt-7 flex items-center justify-center gap-6">
            <Start t={t} /><Link href="/login" className="inline-flex min-h-11 items-center text-sm hover:text-brand">{t.login}</Link>
          </div>
        </section>
      </main>
      <footer className="mx-auto max-w-6xl px-5 py-12 sm:px-6">
        <div className="flex flex-wrap justify-between gap-6">
          <div><Brand /><p className="mt-2 text-sm text-text-secondary">{t.about}</p></div>
          <nav className="flex flex-wrap gap-x-5 text-sm text-text-secondary">
            <Links t={t} />
            <Link className="inline-flex min-h-11 items-center hover:text-brand" href="/login">{t.login}</Link>
            <Link className="inline-flex min-h-11 items-center text-brand" href={startHref}>{t.start}</Link>
          </nav>
        </div>
        <div className="mt-8 flex flex-wrap items-center justify-between gap-x-4 border-t border-border-default pt-3 text-xs text-text-secondary">
          <span>© ReNote</span>
          <div className="flex flex-wrap gap-x-4">
            {PUBLIC_LEGAL_LINKS.map(({ href }) => <Link className="inline-flex min-h-11 items-center hover:text-brand" key={href} href={href}>{t.legal[href]}</Link>)}
          </div>
        </div>
      </footer>
    </div>
  )
}
