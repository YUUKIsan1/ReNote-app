import type { MetadataRoute } from "next"

type ShareManifest = MetadataRoute.Manifest & {
  share_target: { action: string; method: "POST"; enctype: "application/x-www-form-urlencoded"; params: { title: string; text: string; url: string } }
}

export default function manifest(): ShareManifest {
  return {
    id: "/",
    share_target: { action: "/share/receive", method: "POST", enctype: "application/x-www-form-urlencoded", params: { title: "title", text: "text", url: "url" } },
    name: "ReNote",
    short_name: "ReNote",
    description: "プロジェクト、タスク、ドキュメントをひとつの流れにするワークスペース。",
    lang: "ja",
    dir: "ltr",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    display_override: ["standalone", "minimal-ui"],
    background_color: "#0b0d0c",
    theme_color: "#0b0d0c",
    categories: ["productivity"],
    prefer_related_applications: false,
    icons: [
      {
        src: "/brand/pwa/icon-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/brand/pwa/icon-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "any",
      },
      {
        src: "/brand/pwa/maskable-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/brand/pwa/maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
    shortcuts: [
      {
        name: "ホーム",
        url: "/dashboard",
        icons: [{ src: "/brand/pwa/shortcut-96.png", sizes: "96x96" }],
      },
      {
        name: "タスク",
        url: "/tasks",
        icons: [{ src: "/brand/pwa/shortcut-96.png", sizes: "96x96" }],
      },
      {
        name: "メモ",
        url: "/memos",
        icons: [{ src: "/brand/pwa/shortcut-96.png", sizes: "96x96" }],
      },
      {
        name: "プロジェクト",
        url: "/projects",
        icons: [{ src: "/brand/pwa/shortcut-96.png", sizes: "96x96" }],
      },
    ],
    screenshots: [
      {
        src: "/brand/pwa/home-narrow.png",
        sizes: "1170x2532",
        type: "image/png",
        form_factor: "narrow",
        label: "ホーム — 次の作業と今日の予定",
      },
      {
        src: "/brand/pwa/project-narrow.png",
        sizes: "1170x2532",
        type: "image/png",
        form_factor: "narrow",
        label: "タスクとドキュメントをまとめたプロジェクトボード",
      },
      {
        src: "/brand/pwa/home-wide.png",
        sizes: "1920x1080",
        type: "image/png",
        form_factor: "wide",
        label: "ホーム — 次の作業と今日の予定",
      },
    ],
  }
}
