"use client"

import Link from "next/link"
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  Circle,
  FileText,
  FolderKanban,
  Globe2,
  Home,
  LayoutGrid,
  Menu,
  PenLine,
  Presentation,
  Search,
  ShieldCheck,
  Sparkles,
  StickyNote,
  UserRound,
  X,
} from "lucide-react"
import { ReNoteMark } from "@/components/layout/ReNoteMark"
import { useEffect, useState } from "react"
import {
  localeData,
  type Locale,
  type ShowcaseStage,
} from "./locale-data"
import "./renote-landing.css"

const stageIcons: Record<ShowcaseStage, typeof FolderKanban> = {
  home: Home,
  project: FolderKanban,
  document: FileText,
  publish: Globe2,
  profile: UserRound,
}

const capabilityIcons = [
  FolderKanban,
  FileText,
  Presentation,
  UserRound,
  ShieldCheck,
  LayoutGrid,
]

const shellIcons = {
  home: Home,
  project: FolderKanban,
  document: FileText,
  publish: Globe2,
  profile: UserRound,
}

export function ReNoteLandingPage() {
  const [locale, setLocale] = useState<Locale>("ja")
  const [activeStage, setActiveStage] = useState<ShowcaseStage>("home")
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const t = localeData[locale]
  const currentStage =
    t.showcase.stages.find((item) => item.id === activeStage) ??
    t.showcase.stages[0]

  useEffect(() => {
    const savedLocale = window.localStorage.getItem("renote-landing-locale")
    if (savedLocale === "en" || savedLocale === "ja") {
      const frame = window.requestAnimationFrame(() => setLocale(savedLocale))
      return () => window.cancelAnimationFrame(frame)
    }
  }, [])

  useEffect(() => {
    const originalLang = document.documentElement.lang
    const originalTitle = document.title
    const description = document.querySelector<HTMLMetaElement>(
      'meta[name="description"]',
    )
    const originalDescription = description?.getAttribute("content")

    return () => {
      document.documentElement.lang = originalLang
      document.title = originalTitle
      if (description && originalDescription !== null && originalDescription !== undefined) {
        description.setAttribute("content", originalDescription)
      }
    }
  }, [])

  useEffect(() => {
    document.documentElement.lang = locale
    document.title = t.metadata.title
    document
      .querySelector<HTMLMetaElement>('meta[name="description"]')
      ?.setAttribute("content", t.metadata.description)
  }, [locale, t.metadata.description, t.metadata.title])

  function changeLocale(nextLocale: Locale) {
    setLocale(nextLocale)
    window.localStorage.setItem("renote-landing-locale", nextLocale)
  }

  return (
    <main
      className="rn-landing"
      data-locale={locale}
      id="top"
      lang={locale}
    >
      <div aria-hidden="true" className="rn-grid" />
      <header className="rn-header">
        <a aria-label={t.a11y.home} className="rn-brand" href="#top">
          <ReNoteMark className="rn-mark" />
          <span>ReNote</span>
        </a>

        <nav aria-label={t.a11y.primaryNavigation} className="rn-nav">
          {t.header.nav.map((item) => (
            <a href={item.href} key={item.href}>
              {item.label}
            </a>
          ))}
        </nav>

        <div className="rn-header-actions">
          <div
            aria-label={t.a11y.languageSwitcher}
            className="rn-locale"
            role="group"
          >
            <button
              aria-pressed={locale === "ja"}
              lang="ja"
              onClick={() => changeLocale("ja")}
              type="button"
            >
              JP
            </button>
            <button
              aria-pressed={locale === "en"}
              lang="en"
              onClick={() => changeLocale("en")}
              type="button"
            >
              EN
            </button>
          </div>
          <Link className="rn-sign-in" href="/login">
            {t.header.signIn}
          </Link>
          <Link
            className="rn-button rn-button-small"
            href="/login?next=%2Fdashboard"
          >
            {t.header.start}
            <ArrowUpRight aria-hidden="true" />
          </Link>
          <button
            aria-expanded={mobileMenuOpen}
            aria-label={
              mobileMenuOpen ? t.header.closeMenu : t.header.openMenu
            }
            className="rn-menu-button"
            onClick={() => setMobileMenuOpen((current) => !current)}
            type="button"
          >
            {mobileMenuOpen ? (
              <X aria-hidden="true" />
            ) : (
              <Menu aria-hidden="true" />
            )}
          </button>
        </div>

        {mobileMenuOpen && (
          <nav
            aria-label={t.a11y.primaryNavigation}
            className="rn-mobile-menu"
          >
            {t.header.nav.map((item) => (
              <a
                href={item.href}
                key={item.href}
                onClick={() => setMobileMenuOpen(false)}
              >
                {item.label}
                <ArrowUpRight aria-hidden="true" />
              </a>
            ))}
            <Link href="/login" onClick={() => setMobileMenuOpen(false)}>
              {t.header.signIn}
              <ArrowUpRight aria-hidden="true" />
            </Link>
            <Link
              className="rn-mobile-menu-start"
              href="/login?next=%2Fdashboard"
              onClick={() => setMobileMenuOpen(false)}
            >
              {t.header.start}
              <ArrowUpRight aria-hidden="true" />
            </Link>
          </nav>
        )}
      </header>

      <section className="rn-hero">
        <div aria-hidden="true" className="rn-hero-glow" />
        <div className="rn-hero-copy">
          <div className="rn-hero-kicker">
            <Sparkles aria-hidden="true" />
            {t.hero.eyebrow}
          </div>
          <h1>
            {t.hero.titleMain}
            <em>{t.hero.titleEmphasis}</em>
          </h1>
          <p>{t.hero.lede}</p>
          <div className="rn-hero-actions">
            <Link
              className="rn-button"
              href="/login?next=%2Fdashboard"
            >
              {t.hero.primaryCta}
              <ArrowUpRight aria-hidden="true" />
            </Link>
            <a className="rn-button rn-button-secondary" href="#product">
              {t.hero.secondaryCta}
              <ArrowRight aria-hidden="true" />
            </a>
          </div>
          <div className="rn-proof-row">
            {t.hero.proofs.map((proof) => (
              <span key={proof}>
                <Check aria-hidden="true" />
                {proof}
              </span>
            ))}
          </div>
        </div>

        <div className="rn-hero-visual">
          <div className="rn-hero-shot">
            <div className="rn-preview-shell">
              <div className="rn-preview-bar">
                <div className="rn-preview-brand">
                  <ReNoteMark className="rn-mark" />
                  <span>ReNote</span>
                </div>
                <div className="rn-preview-search">
                  <Search aria-hidden="true" />
                  <span>{t.showcase.shell.search}</span>
                </div>
                <strong>TU</strong>
              </div>
              <div className="rn-preview-workspace">
                <nav
                  aria-label={t.showcase.shell.navigation}
                  className="rn-preview-navigation"
                >
                  {t.showcase.shell.items.map(([id, label]) => {
                    const Icon = shellIcons[id]
                    const active = id === "home"

                    return (
                      <span className={active ? "active" : ""} key={id}>
                        <Icon aria-hidden="true" />
                        {label}
                      </span>
                    )
                  })}
                </nav>
                <div className="rn-preview-surface">
                  <ProductPreview activeStage="home" locale={locale} />
                </div>
              </div>
            </div>
          </div>
          <div className="rn-float-card rn-float-project">
            <span>
              <FolderKanban aria-hidden="true" />
              {t.showcase.project.title}
            </span>
            <div className="rn-float-progress">
              <i />
            </div>
            <strong>{t.showcase.project.progress}</strong>
          </div>
          <div className="rn-float-card rn-float-approval">
            <span>
              <Check aria-hidden="true" />
              {t.showcase.home.queueTitle}
            </span>
            <strong>
              {t.showcase.home.action}
              <ArrowUpRight aria-hidden="true" />
            </strong>
          </div>
          <div className="rn-float-card rn-float-post">
            <span>
              <StickyNote aria-hidden="true" />
              {locale === "ja" ? "メモ" : "Memo"}
            </span>
            <strong>{t.memoFlow.cards[2][1]}</strong>
          </div>
        </div>
      </section>

      <section aria-label={t.a11y.loop} className="rn-loop-strip">
        {t.loop.items.map(([value, label]) => (
          <article key={label}>
            <strong>{value}</strong>
            <span>{label}</span>
          </article>
        ))}
      </section>

      <section className="rn-showcase rn-section" id="product">
        <div className="rn-section-heading">
          <div>
            <p className="rn-eyebrow">{t.showcase.eyebrow}</p>
            <h2>
              {t.showcase.title}
              <em>{t.showcase.titleEmphasis}</em>
            </h2>
          </div>
          <p>{t.showcase.lede}</p>
        </div>

        <div
          aria-label={t.a11y.productShowcase}
          className="rn-product-stage"
        >
          <nav
            aria-label={t.a11y.stageNavigation}
            className="rn-stage-tabs"
          >
            {t.showcase.stages.map((stage) => {
              const Icon = stageIcons[stage.id]
              const active = activeStage === stage.id
              return (
                <button
                  aria-pressed={active}
                  className={active ? "active" : ""}
                  key={stage.id}
                  onClick={() => setActiveStage(stage.id)}
                  type="button"
                >
                  <span>
                    <Icon aria-hidden="true" />
                  </span>
                  <i>
                    <strong>{stage.label}</strong>
                    <small>{stage.shortLabel}</small>
                  </i>
                  <ChevronRight aria-hidden="true" />
                </button>
              )
            })}
          </nav>

          <div className="rn-stage-copy">
            <p>{currentStage.kicker}</p>
            <h3>{currentStage.title}</h3>
            <span>{currentStage.body}</span>
            <Link href={currentStage.href}>
              {t.showcase.openSurface}
              <ArrowUpRight aria-hidden="true" />
            </Link>
          </div>

          <div className="rn-preview-shell">
            <div className="rn-preview-bar">
              <div className="rn-preview-brand">
                <ReNoteMark className="rn-mark" />
                <span>ReNote</span>
              </div>
              <div className="rn-preview-search">
                <Search aria-hidden="true" />
                <span>{t.showcase.shell.search}</span>
              </div>
              <strong>TU</strong>
            </div>
            <div className="rn-preview-workspace">
              <nav
                aria-label={t.showcase.shell.navigation}
                className="rn-preview-navigation"
              >
                {t.showcase.shell.items.map(([id, label]) => {
                  const Icon = shellIcons[id]
                  const active = id === activeStage

                  return (
                    <span className={active ? "active" : ""} key={id}>
                      <Icon aria-hidden="true" />
                      {label}
                    </span>
                  )
                })}
              </nav>
              <div className="rn-preview-surface">
                <ProductPreview activeStage={activeStage} locale={locale} />
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="rn-workflow rn-section" id="workflow">
        <div className="rn-workflow-intro">
          <p className="rn-eyebrow">{t.workflow.eyebrow}</p>
          <h2>
            {t.workflow.title}
            <em>{t.workflow.titleEmphasis}</em>
          </h2>
          <p>{t.workflow.lede}</p>
        </div>
        <div className="rn-workflow-list">
          {t.workflow.steps.map(([number, title, body]) => (
            <article key={number}>
              <span>{number}</span>
              <div>
                <h3>{title}</h3>
                <p>{body}</p>
              </div>
              <i>
                <Check aria-hidden="true" />
              </i>
            </article>
          ))}
        </div>
      </section>

      <MemoFlowSection locale={locale} />

      <section className="rn-capabilities rn-section">
        <div className="rn-section-heading">
          <div>
            <p className="rn-eyebrow">{t.capabilities.eyebrow}</p>
            <h2>
              {t.capabilities.title}
              <em>{t.capabilities.titleEmphasis}</em>
            </h2>
          </div>
          <p>{t.capabilities.lede}</p>
        </div>
        <div className="rn-capability-grid">
          {t.capabilities.items.map(([title, body, label, details], index) => {
            const Icon = capabilityIcons[index]
            return (
              <article
                aria-label={`${title}: ${body}`}
                key={title}
                tabIndex={0}
              >
                <div className="rn-capability-head">
                  <span>
                    <Icon aria-hidden="true" />
                  </span>
                  <small>{label}</small>
                </div>
                <h3>{title}</h3>
                <p>{body}</p>
                <div className="rn-capability-detail">
                  <strong>
                    {locale === "ja" ? "できること" : "What it enables"}
                  </strong>
                  <ul>
                    {details.map((detail) => (
                      <li key={detail}>
                        <Check aria-hidden="true" />
                        {detail}
                      </li>
                    ))}
                  </ul>
                </div>
                <i>0{index + 1}</i>
              </article>
            )
          })}
        </div>
      </section>

      <section className="rn-publishing rn-section" id="publishing">
        <div className="rn-publishing-copy">
          <p className="rn-eyebrow">{t.publishing.eyebrow}</p>
          <h2>
            {t.publishing.title}
            <em>{t.publishing.titleEmphasis}</em>
          </h2>
          <p>{t.publishing.lede}</p>
          <div className="rn-publishing-note">
            <ShieldCheck aria-hidden="true" />
            <span>{t.publishing.note}</span>
          </div>
          <Link className="rn-inline-link" href="/posts">
            {t.publishing.cta}
            <ArrowUpRight aria-hidden="true" />
          </Link>
        </div>
        <div className="rn-format-stack">
          {t.publishing.formats.map(([label, title, body], index) => (
            <article className={index === 1 ? "rn-slide-card" : ""} key={label}>
              <div>
                <span>
                  {index === 0 ? (
                    <PenLine aria-hidden="true" />
                  ) : (
                    <Presentation aria-hidden="true" />
                  )}
                </span>
                <small>{label}</small>
              </div>
              <h3>{title}</h3>
              <p>{body}</p>
              <ArrowUpRight aria-hidden="true" />
            </article>
          ))}
        </div>
      </section>

      <section className="rn-principles rn-section" id="principles">
        <div>
          <p className="rn-eyebrow">{t.principles.eyebrow}</p>
          <h2>
            {t.principles.title}
            <em>{t.principles.titleEmphasis}</em>
          </h2>
        </div>
        <div className="rn-principle-list">
          {t.principles.items.map(([title, body], index) => (
            <article key={title}>
              <span>0{index + 1}</span>
              <div>
                <h3>{title}</h3>
                <p>{body}</p>
              </div>
            </article>
          ))}
        </div>
      </section>

      <section className="rn-final-cta">
        <div aria-hidden="true" className="rn-cta-orbit rn-cta-orbit-one" />
        <div aria-hidden="true" className="rn-cta-orbit rn-cta-orbit-two" />
        <ReNoteMark className="rn-mark" />
        <p className="rn-eyebrow">{t.finalCta.eyebrow}</p>
        <h2>
          {t.finalCta.title}
          <em>{t.finalCta.titleEmphasis}</em>
        </h2>
        <p>{t.finalCta.body}</p>
        <div>
          <Link
            className="rn-button"
            href="/login?next=%2Fdashboard"
          >
            {t.finalCta.primary}
            <ArrowUpRight aria-hidden="true" />
          </Link>
          <Link className="rn-button rn-button-secondary" href="/posts">
            {t.finalCta.secondary}
            <ArrowRight aria-hidden="true" />
          </Link>
        </div>
        <small>{t.finalCta.footnote}</small>
      </section>

      <footer className="rn-footer">
        <div className="rn-footer-brand">
          <a aria-label={t.a11y.home} className="rn-brand" href="#top">
            <ReNoteMark className="rn-mark" />
            <span>ReNote</span>
          </a>
          <p>{t.footer.description}</p>
        </div>
        <div className="rn-footer-links">
          {t.footer.groups.map((group) => (
            <div key={group.title}>
              <strong>{group.title}</strong>
              {group.links.map(([label, href]) => (
                <Link href={href} key={label}>
                  {label}
                </Link>
              ))}
            </div>
          ))}
        </div>
        <div className="rn-footer-bottom">
          <span>{t.footer.copyright}</span>
          <span>{t.footer.closing}</span>
        </div>
      </footer>
    </main>
  )
}

function MemoFlowSection({ locale }: { locale: Locale }) {
  const t = localeData[locale].memoFlow

  return (
    <section className="rn-memo-flow rn-section" id="memo-flow">
      <div className="rn-memo-flow-intro">
        <p className="rn-eyebrow">{t.eyebrow}</p>
        <h2>
          {t.title}
          <em>{t.titleEmphasis}</em>
        </h2>
        <p>{t.lede}</p>
        <div aria-hidden="true" className="rn-memo-flow-line">
          <span />
        </div>
      </div>
      <div className="rn-memo-stack">
        {t.cards.map(([label, title, body, meta], index) => (
          <article
            className={`rn-memo-card rn-memo-card-${index + 1}`}
            key={label}
          >
            <header>
              <span>0{index + 1}</span>
              <small>{label}</small>
              <StickyNote aria-hidden="true" />
            </header>
            <div>
              <h3>{title}</h3>
              <p>{body}</p>
            </div>
            <footer>
              <span>{meta}</span>
              <ArrowUpRight aria-hidden="true" />
            </footer>
          </article>
        ))}
      </div>
    </section>
  )
}

function ProductPreview({
  activeStage,
  locale,
}: {
  activeStage: ShowcaseStage
  locale: Locale
}) {
  const t = localeData[locale].showcase
  const [publishFormatIndex, setPublishFormatIndex] = useState(0)

  if (activeStage === "project") {
    return (
      <div className="rn-project-preview">
        <div className="rn-project-head">
          <div>
            <small>{t.project.space}</small>
            <h4>{t.project.title}</h4>
          </div>
          <span>{t.project.progress}</span>
        </div>
        <div className="rn-project-tabs">
          {t.project.tabs.map((tab, index) => (
            <span className={index === 0 ? "active" : ""} key={tab}>
              {tab}
            </span>
          ))}
        </div>
        <div className="rn-kanban">
          {t.project.columns.map((column) => (
            <section key={column.title}>
              <header>
                <strong>{column.title}</strong>
                <span>{column.count}</span>
              </header>
              {column.cards.map(([title, meta, badge]) => (
                <article key={title}>
                  <small>{badge}</small>
                  <h5>{title}</h5>
                  <p>
                    <Circle aria-hidden="true" />
                    {meta}
                  </p>
                </article>
              ))}
            </section>
          ))}
        </div>
      </div>
    )
  }

  if (activeStage === "home") {
    return (
      <div className="rn-home-preview">
        <div className="rn-home-hero">
          <small>{t.home.eyebrow}</small>
          <h4>{t.home.title}</h4>
          <p>{t.home.body}</p>
        </div>
        <div className="rn-home-metrics">
          {t.home.metrics.map(([value, label]) => (
            <article key={label}>
              <strong>{value}</strong>
              <span>{label}</span>
            </article>
          ))}
        </div>
        <div className="rn-home-queue">
          <header>
            <span>{t.home.queueTitle}</span>
            <button type="button">
              {t.home.action}
              <ArrowUpRight aria-hidden="true" />
            </button>
          </header>
          {t.home.queue.map(([type, title, meta]) => (
            <article key={title}>
              <small>{type}</small>
              <h5>{title}</h5>
              <span>{meta}</span>
            </article>
          ))}
        </div>
      </div>
    )
  }

  if (activeStage === "document") {
    return (
      <div className="rn-document-preview">
        <div className="rn-document-main">
          <div className="rn-document-meta">
            <span>{t.document.breadcrumb}</span>
            <strong>
              <Check aria-hidden="true" />
              {t.document.state}
            </strong>
          </div>
          <h4>{t.document.title}</h4>
          <div className="rn-document-tags">
            {t.document.tags.map((tag) => (
              <span key={tag}>{tag}</span>
            ))}
          </div>
          <p>{t.document.body}</p>
          <div className="rn-editor-lines" aria-hidden="true">
            <i />
            <i />
            <i />
          </div>
        </div>
        <aside>
          <h5>{t.document.sideTitle}</h5>
          {t.document.sideItems.map(([label, value]) => (
            <div key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
            </div>
          ))}
          <button type="button">
            {t.document.save}
            <Check aria-hidden="true" />
          </button>
        </aside>
      </div>
    )
  }

  if (activeStage === "publish") {
    const selectedFormatIndex = Math.min(
      publishFormatIndex,
      t.publish.formats.length - 1,
    )
    const selectedFormat = t.publish.formats[selectedFormatIndex]
    const selectedPreview = t.publish.previews[selectedFormatIndex]

    return (
      <div className="rn-publish-preview">
        <div className="rn-publish-meta">
          <span>{t.publish.breadcrumb}</span>
          <strong>
            <ShieldCheck aria-hidden="true" />
            {t.publish.approval}
          </strong>
        </div>
        <h4>{t.publish.title}</h4>
        <div className="rn-format-choice">
          <small>{t.publish.formatLabel}</small>
          <div>
            {t.publish.formats.map((format, index) => (
              <button
                aria-pressed={index === selectedFormatIndex}
                className={index === selectedFormatIndex ? "active" : ""}
                key={format}
                onClick={() => setPublishFormatIndex(index)}
                type="button"
              >
                {index === 0 ? (
                  <FileText aria-hidden="true" />
                ) : (
                  <Presentation aria-hidden="true" />
                )}
                {format}
              </button>
            ))}
          </div>
        </div>
        <article>
          <span>{selectedFormat}</span>
          <h5>{selectedPreview.title}</h5>
          <p>{selectedPreview.body}</p>
        </article>
        <div className="rn-public-url">
          <span>{t.publish.urlLabel}</span>
          <strong>{t.publish.url}</strong>
        </div>
        <div className="rn-publish-actions">
          <button type="button">{t.publish.draft}</button>
          <button type="button">
            {t.publish.publish}
            <ArrowUpRight aria-hidden="true" />
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="rn-profile-preview">
      <div className="rn-profile-hero">
        <div className="rn-avatar">TU</div>
        <div>
          <small>{t.profile.label}</small>
          <h4>{t.profile.name}</h4>
          <span>{t.profile.handle}</span>
          <p>{t.profile.bio}</p>
        </div>
        <strong>{t.profile.count}</strong>
      </div>
      <div className="rn-profile-posts">
        {t.profile.posts.map(([type, title, meta]) => (
          <article key={title}>
            <span>{type}</span>
            <h5>{title}</h5>
            <p>{meta}</p>
            <ArrowUpRight aria-hidden="true" />
          </article>
        ))}
      </div>
      <div className="rn-profile-footer">
        <span>{t.profile.viewAll}</span>
        <ArrowRight aria-hidden="true" />
      </div>
    </div>
  )
}
