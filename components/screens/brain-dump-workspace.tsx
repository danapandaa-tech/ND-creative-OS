'use client'

/**
 * Brain Dump: one conversation, one next action at the end of it.
 *
 * Messages are read back from the server, so a refresh or another device shows
 * the same thread. A failed answer keeps the words and offers a retry with the
 * same key, so it cannot create a duplicate message or a duplicate next action.
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useBrainDumpStore, usePilotStore, type TurnOutcome } from '@/lib/stores'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Textarea } from '@/components/ui/textarea'
import {
  AlertCircle,
  Bookmark,
  Check,
  Compass,
  Copy,
  HelpCircle,
  Loader2,
  Plus,
  RotateCcw,
  Send,
} from 'lucide-react'
import { EnergyCheckIn } from '@/components/energy-check-in'
import { splitAssistantText } from '@/lib/assistant-text'
import { cn } from '@/lib/utils'
import { ModelStatusCard } from './sign-in'
import { NextActionPanel, smallerRequest } from '@/components/next-action'
import { PlanStatus, TrialEndedCard } from './upgrade'

/** A turn that failed, plus the key needed to retry it without duplicating. */
interface PendingRetry {
  key: string
  conversationId: string | null
  projectId: string | null
  text: string
}

function newKey(): string {
  return `web-${crypto.randomUUID()}`
}

export function BrainDumpWorkspace() {
  const { currentInput, setCurrentInput, clearCurrentInput } = useBrainDumpStore()

  const submitting = usePilotStore((s) => s.submitting)
  const submitTurn = usePilotStore((s) => s.submitTurn)
  const activeConversationId = usePilotStore((s) => s.activeConversationId)
  const messages = usePilotStore((s) => s.messages)
  const latestAction = usePilotStore((s) => s.latestAction)
  const facts = usePilotStore((s) => s.facts)
  const projects = usePilotStore((s) => s.projects)
  const conversations = usePilotStore((s) => s.conversations)

  const [outcome, setOutcome] = useState<TurnOutcome | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  /** Shown in the thread straight away, before the server has stored it. */
  const [sending, setSending] = useState<string | null>(null)
  /**
   * "New brain dump" cannot be expressed by re-reading /api/pilot/state: that
   * route always resolves an active conversation, so it hands back the one we
   * are trying to leave. This flag is the only way to send a turn with no
   * conversationId, which is what makes the engine create a fresh project.
   */
  const [composingNew, setComposingNew] = useState(false)
  const lastMessageRef = useRef<HTMLDivElement>(null)
  const replyRef = useRef<HTMLTextAreaElement>(null)
  /** Held in a ref, not state: a retry must reuse the exact key that failed. */
  const pendingRetryRef = useRef<PendingRetry | null>(null)

  const activeProject =
    projects.find((p) => p.id === conversations.find((c) => c.id === activeConversationId)?.projectId) ??
    null

  const continuing = !composingNew && Boolean(activeConversationId)
  /** The stored thread belongs to the previous conversation while starting anew. */
  const visibleMessages = composingNew ? [] : messages

  // Start of the newest message, so a long answer is read from its first line.
  useEffect(() => {
    if (outcome || sending) lastMessageRef.current?.scrollIntoView({ block: 'start' })
  }, [outcome, sending])

  const runTurn = useCallback(
    async (text: string, key: string, conversationId: string | null) => {
      if (usePilotStore.getState().submitting) return
      setSending(text)
      setOutcome(null)
      const result = await submitTurn({ text, conversationId, idempotencyKey: key })
      setSending(null)

      // Any turn that reached the engine now has a conversation, including one
      // where the model then failed: the project and the user message are
      // already stored. Leave "new brain dump" mode at that point so a retry
      // continues that conversation instead of starting yet another project.
      const gotConversation =
        'conversationId' in result && typeof result.conversationId === 'string' && result.conversationId
      if (gotConversation) setComposingNew(false)

      if (result.ok) {
        pendingRetryRef.current = null
        setOutcome(result)
        // The draft became a stored message; the thread below shows it now.
        if (useBrainDumpStore.getState().currentInput.trim() === text) clearCurrentInput()
        return result
      }

      if (result.kind === 'model_failure' || result.kind === 'trial_ended') {
        pendingRetryRef.current = {
          key,
          conversationId: result.conversationId,
          projectId: result.projectId,
          text,
        }
        // Saved to the thread already, so the box is free for the next thought.
        if (useBrainDumpStore.getState().currentInput.trim() === text) clearCurrentInput()
      } else if (!result.status || result.status === 409 || result.status >= 500) {
        pendingRetryRef.current = { text, key, conversationId, projectId: null }
      } else {
        pendingRetryRef.current = null
      }
      setOutcome(result)
      return result
    },
    [submitTurn, clearCurrentInput]
  )

  const handleSubmit = useCallback(async () => {
    const text = currentInput.trim()
    if (!text || submitting) return
    const pending = pendingRetryRef.current
    const target = continuing ? activeConversationId : null
    const reuse = pending && pending.text === text && pending.conversationId === target
    await runTurn(text, reuse ? pending.key : newKey(), target)
  }, [currentInput, submitting, runTurn, continuing, activeConversationId])

  const handleRetry = useCallback(async () => {
    const pending = pendingRetryRef.current
    if (!pending || submitting) return
    // Same key, same conversation: the server replays or resumes, never
    // duplicates the user message or the next action.
    await runTurn(pending.text, pending.key, pending.conversationId)
  }, [submitting, runTurn])

  /** Directives are answered from stored state and never call the model. */
  const sendDirective = useCallback(
    async (text: string) => {
      if (submitting) return
      await runTurn(text, newKey(), continuing ? activeConversationId : null)
    },
    [submitting, runTurn, continuing, activeConversationId]
  )

  const startNewBrainDump = useCallback(() => {
    pendingRetryRef.current = null
    setOutcome(null)
    setComposingNew(true)
  }, [])

  const copyToClipboard = (text: string, id: string) => {
    navigator.clipboard.writeText(text)
    setCopiedId(id)
    setTimeout(() => setCopiedId(null), 2000)
  }

  const failure = outcome && !outcome.ok && outcome.kind === 'model_failure' ? outcome : null
  const rejected = outcome && !outcome.ok && outcome.kind === 'rejected' ? outcome : null
  const trialEnded = outcome && !outcome.ok && outcome.kind === 'trial_ended' ? outcome : null
  /** A free answer that belongs to no conversation, so the thread cannot show it. */
  const loose = outcome?.ok && outcome.kind === 'directive' && !outcome.conversationId ? outcome.text : null

  const inThread = visibleMessages.length > 0 || sending !== null
  // The server stores the words before it answers, so a refresh can bring them in first.
  const showSending = sending !== null && visibleMessages.at(-1)?.content !== sending

  return (
    <div className="min-h-screen p-4 md:p-6 lg:p-8">
      <div className="mx-auto max-w-3xl space-y-4">
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">Brain Dump</h1>
            <p className="break-words text-muted-foreground">
              {inThread && activeProject && !composingNew
                ? activeProject.title
                : 'Say the messy version. We talk it through and find one step.'}
            </p>
          </div>
          {continuing && inThread && (
            <Button
              variant="outline"
              onClick={startNewBrainDump}
              disabled={submitting}
              className="h-11 gap-2 md:h-9"
            >
              <Plus className="h-4 w-4" />
              New brain dump
            </Button>
          )}
        </header>

        {inThread && (
          <div className="space-y-3" role="log" aria-label="Conversation">
            {visibleMessages.map((m, i) => (
              <div
                key={m.id}
                ref={!showSending && i === visibleMessages.length - 1 ? lastMessageRef : undefined}
                className="scroll-mt-20"
              >
                <Bubble
                  mine={m.role === 'user'}
                  content={m.content}
                  currentStep={latestAction?.title ?? null}
                  copied={copiedId === m.id}
                  onCopy={(text) => copyToClipboard(text, m.id)}
                />
              </div>
            ))}
            {showSending && (
              <div ref={lastMessageRef} className="scroll-mt-20">
                <Bubble mine content={sending} />
              </div>
            )}
            {sending !== null && (
              <p role="status" className="flex items-center gap-2 px-1 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                Thinking…
              </p>
            )}
          </div>
        )}

        {loose && (
          <Card className="bg-card border-border">
            <CardContent className="whitespace-pre-line text-sm text-foreground">{loose}</CardContent>
          </Card>
        )}

        {failure && (
          <Card role="alert" className="bg-card border-destructive/40">
            <CardContent className="space-y-3 text-sm">
              <p className="flex items-start gap-2 text-foreground">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                {failure.error.includes('HTTP 429')
                  ? 'Lots of people are asking at once. Your words are saved, so try again in a minute.'
                  : failure.retryable
                  ? 'I could not answer that just now. Your words are saved.'
                  : 'The AI is not available at the moment. Your words are saved.'}
              </p>
              {failure.retryable && <RetryButton onClick={handleRetry} busy={submitting} />}
            </CardContent>
          </Card>
        )}

        {trialEnded && (
          <TrialEndedCard
            key={visibleMessages.at(-1)?.id}
            message={trialEnded.error}
            onRetry={handleRetry}
            busy={submitting}
          />
        )}

        {rejected && (
          <Card role="alert" className="bg-card border-destructive/40">
            <CardContent className="space-y-3 text-sm">
              <p className="flex items-start gap-2 text-foreground">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                {rejected.error}
              </p>
              {pendingRetryRef.current && <RetryButton onClick={handleRetry} busy={submitting} />}
            </CardContent>
          </Card>
        )}

        {!composingNew && sending === null && (
          <NextActionPanel
            action={latestAction}
            onSmaller={(action) => void runTurn(smallerRequest(action), newKey(), action.conversationId)}
          />
        )}

        <Card className="bg-card border-border">
          <CardContent className="space-y-4">
            {!inThread && <EnergyCheckIn />}

            {inThread && continuing && (
              <div className="flex flex-wrap gap-2">
                {latestAction && (
                  <Button
                    variant="outline"
                    className="h-11 md:h-9"
                    disabled={submitting}
                    onClick={() => void runTurn('Help me start this step.', newKey(), activeConversationId)}
                  >
                    Help me start
                  </Button>
                )}
                <Button
                  variant="outline"
                  className="h-11 md:h-9"
                  disabled={submitting}
                  onClick={() => {
                    if (!currentInput.trim()) setCurrentInput("That's not what I meant. ")
                    replyRef.current?.focus()
                  }}
                >
                  Not what I meant
                </Button>
              </div>
            )}

            <Textarea
              ref={replyRef}
              aria-label={inThread ? 'Your reply' : 'Your brain dump'}
              placeholder={
                inThread
                  ? 'Reply, ask a question, or say what changed…'
                  : 'What is on your mind? Half sentences are fine.'
              }
              value={currentInput}
              onChange={(e) => setCurrentInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  void handleSubmit()
                }
              }}
              className={cn(
                'resize-none bg-secondary/50 border-border focus:border-primary',
                inThread ? 'min-h-[88px]' : 'min-h-[160px] md:min-h-[220px]'
              )}
              disabled={submitting}
            />

            <div className="flex items-center justify-between gap-3">
              <PlanStatus />
              <Button
                onClick={handleSubmit}
                disabled={!currentInput.trim() || submitting}
                className="ml-auto h-11 shrink-0 gap-2 md:h-9"
              >
                {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                Send
              </Button>
            </div>

            {inThread && (
              <details className="text-sm text-muted-foreground">
                <summary className="cursor-pointer select-none py-2">Change today’s energy</summary>
                <div className="pt-2">
                  <EnergyCheckIn />
                </div>
              </details>
            )}

            <div className="flex flex-wrap gap-2 border-t border-border pt-4">
              {continuing && inThread && (
                <QuickAction icon={Bookmark} label="Save for later" disabled={submitting}
                  onClick={() => sendDirective('save this for later')} />
              )}
              <QuickAction icon={Compass} label="Where was I?" disabled={submitting}
                onClick={() => sendDirective('where was I?')} />
              <QuickAction icon={HelpCircle} label="Help" disabled={submitting}
                onClick={() => sendDirective('/help')} />
            </div>

            <ModelStatusCard />
          </CardContent>
        </Card>

        {inThread && !composingNew && facts.length > 0 && (
          <details className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
            <summary className="cursor-pointer select-none">What I remember about you ({facts.length})</summary>
            <ul className="mt-3 list-disc space-y-1 pl-5">
              {facts.map((f) => (
                <li key={f.id} className="break-words">{f.content}</li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </div>
  )
}

function Bubble({
  mine,
  content,
  currentStep = null,
  copied = false,
  onCopy,
}: {
  mine: boolean
  content: string
  /** Title of the step in the card below, which is not repeated here. */
  currentStep?: string | null
  copied?: boolean
  onCopy?: (text: string) => void
}) {
  const { body, step } = mine ? { body: content, step: null } : splitAssistantText(content)
  return (
    <div className={cn('flex', mine && 'justify-end')}>
      <div
        className={cn(
          'max-w-[90%] rounded-2xl px-4 py-3 text-foreground',
          mine ? 'bg-primary/15' : 'bg-secondary/60'
        )}
      >
        <span className="sr-only">{mine ? 'You said: ' : 'Creator OS said: '}</span>
        <p className="whitespace-pre-line break-words">{body}</p>
        {step && !(currentStep && step.startsWith(currentStep)) && (
          <p className="mt-2 break-words text-sm text-muted-foreground">Step I suggested: {step}</p>
        )}
        {!mine && onCopy && (
          <button
            type="button"
            onClick={() => onCopy(body)}
            className="mt-1 inline-flex min-h-8 items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
          >
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        )}
      </div>
    </div>
  )
}

function RetryButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <Button onClick={onClick} disabled={busy} className="h-11 gap-2 md:h-9">
      <RotateCcw className="h-4 w-4" />
      Try again
    </Button>
  )
}

function QuickAction({
  icon: Icon,
  label,
  onClick,
  disabled,
}: {
  icon: typeof Compass
  label: string
  onClick: () => void
  disabled: boolean
}) {
  return (
    <Button variant="ghost" className="h-11 gap-2 text-muted-foreground md:h-9" disabled={disabled} onClick={onClick}>
      <Icon className="h-4 w-4" />
      {label}
    </Button>
  )
}
