"use client"

import { useEffect, useRef, useState, useSyncExternalStore } from "react"
import { Mic, Square } from "lucide-react"

type Recognition = {
  lang: string; interimResults: boolean; continuous: boolean
  start(): void; stop(): void; abort(): void
  onresult: ((event: { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
}
type SpeechWindow = Window & { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
const subscribe = () => () => {}
const speechConstructor = () => typeof window === "undefined" ? undefined : ((window as SpeechWindow).SpeechRecognition ?? (window as SpeechWindow).webkitSpeechRecognition)

export function BotVoiceInput({ disabled, stopKey, onTranscript, onStatus }: { disabled: boolean; stopKey: number; onTranscript: (text: string) => void; onStatus: (message: string) => void }) {
  const supported = useSyncExternalStore(subscribe, () => Boolean(speechConstructor()), () => false)
  const [listening, setListening] = useState(false)
  const active = useRef<Recognition | null>(null)
  const callback = useRef(onTranscript)
  useEffect(() => { callback.current = onTranscript }, [onTranscript])
  useEffect(() => {
    if (disabled) { const current = active.current; active.current = null; current?.abort() }
    return () => {
      const current = active.current
      active.current = null
      current?.abort()
    }
  }, [disabled, stopKey])

  function toggle() {
    if (disabled) return
    if (active.current) { active.current.stop(); return }
    const Constructor = speechConstructor()
    if (!Constructor) return
    const recognition = new Constructor()
    active.current = recognition
    recognition.lang = "ja-JP"
    recognition.interimResults = false
    recognition.continuous = false
    recognition.onresult = event => {
      if (active.current !== recognition) return
      const text: string[] = []
      for (let i = event.resultIndex; i < event.results.length; i++) if (event.results[i].isFinal) text.push(event.results[i][0].transcript)
      if (text.length) callback.current(text.join(" "))
    }
    recognition.onerror = event => {
      if (active.current !== recognition) return
      onStatus(event.error === "not-allowed" ? "マイクの利用が許可されていません。文字で入力するか、ブラウザの設定を確認してください。" : "音声を入力できませんでした。文字で入力するか、もう一度お試しください。")
    }
    recognition.onend = () => { if (active.current === recognition || active.current === null) { active.current = null; setListening(false) } }
    try { recognition.start(); setListening(true); onStatus("認識した文字は指示欄に追加します。ブラウザの音声認識を利用します。") }
    catch { active.current = null; setListening(false); onStatus("音声入力を開始できませんでした。文字で入力してください。") }
  }

  if (!supported) return null
  return <>
    <button type="button" aria-label={listening && !disabled ? "音声入力を停止" : "音声で指示を入力"} aria-pressed={listening && !disabled} title="ブラウザの音声認識で指示を入力" disabled={disabled} onClick={toggle} className="grid h-11 w-11 place-items-center rounded-lg text-text-secondary outline-none hover:bg-hover focus-visible:ring-2 focus-visible:ring-brand/40 disabled:opacity-50">{listening && !disabled ? <Square aria-hidden className="h-4 w-4 text-brand" /> : <Mic aria-hidden className="h-4 w-4" />}</button>
  </>
}
