'use client'

/**
 * Spark: the optional forty-question quiz from ND Cognitive OS.
 *
 * Scored by fixed rules on the server, with no model call. Answers in progress
 * live in the store, so leaving the screen halfway does not lose them. Only the
 * finished result is saved to the account.
 */
import { useState } from 'react'
import { ArrowLeft, ArrowRight, Flame, Loader2 } from 'lucide-react'
import { usePilotStore, useUIStore } from '@/lib/stores'
import { SPARK_QUESTIONS } from '@/lib/pilot/cognitive/spark.ts'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const ANSWERS = ['Strongly disagree', 'Disagree', 'Neutral', 'Agree', 'Strongly agree']

export function SparkScreen() {
  const spark = usePilotStore((s) => s.spark)
  const [retaking, setRetaking] = useState(false)
  return (
    <div className="min-h-screen p-6 lg:p-8">
      <div className="mx-auto max-w-2xl space-y-6">
        {spark && !retaking ? (
          <Profile onRetake={() => setRetaking(true)} />
        ) : (
          <Quiz onDone={() => setRetaking(false)} />
        )}
      </div>
    </div>
  )
}

function Quiz({ onDone }: { onDone: () => void }) {
  const answers = usePilotStore((s) => s.sparkAnswers)
  const setAnswers = usePilotStore((s) => s.setSparkAnswers)
  const submitSpark = usePilotStore((s) => s.submitSpark)
  const [index, setIndex] = useState(Math.min(answers.length, SPARK_QUESTIONS.length - 1))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const pick = async (value: number) => {
    const next = [...answers]
    next[index] = value
    setAnswers(next)
    setError(null)
    if (index < SPARK_QUESTIONS.length - 1) {
      setIndex(index + 1)
      return
    }
    setSaving(true)
    const result = await submitSpark(next)
    setSaving(false)
    if (result.ok) onDone()
    else setError(result.error ?? 'Your answers did not save. Tap your last answer to try again.')
  }

  return (
    <>
      <header className="space-y-2">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-foreground">
          <Flame className="h-6 w-6 text-primary" />
          Spark quiz
        </h1>
        <p className="text-muted-foreground">
          Forty quick questions about how you think, feel and create. Creator OS uses the result to
          word its suggestions around your strengths. It is optional and it is not a diagnosis.
        </p>
      </header>

      <div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
          <div className="h-full bg-primary" style={{ width: `${(answers.length / SPARK_QUESTIONS.length) * 100}%` }} />
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Question {index + 1} of {SPARK_QUESTIONS.length}. You can look at other screens and come back, as
          long as this page stays open.
        </p>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg leading-snug">{SPARK_QUESTIONS[index].text}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2">
          {ANSWERS.map((label, value) => (
            <button
              key={label}
              type="button"
              disabled={saving}
              aria-pressed={answers[index] === value}
              onClick={() => void pick(value)}
              className={cn(
                'min-h-11 w-full rounded-lg border px-4 py-2 text-left text-sm transition-colors',
                answers[index] === value
                  ? 'border-primary bg-primary/15 text-foreground'
                  : 'border-border text-muted-foreground hover:bg-secondary hover:text-foreground'
              )}
            >
              {label}
            </button>
          ))}
          {saving && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> Saving your result…
            </p>
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
        </CardContent>
      </Card>

      <div className="flex justify-between">
        <Button variant="ghost" size="sm" disabled={index === 0 || saving} onClick={() => setIndex(index - 1)}>
          <ArrowLeft className="mr-2 h-4 w-4" /> Back
        </Button>
        {index < answers.length && index < SPARK_QUESTIONS.length - 1 && (
          <Button variant="ghost" size="sm" onClick={() => setIndex(index + 1)}>
            Next <ArrowRight className="ml-2 h-4 w-4" />
          </Button>
        )}
      </div>
    </>
  )
}

function Profile({ onRetake }: { onRetake: () => void }) {
  const spark = usePilotStore((s) => s.spark)
  const setActiveTab = useUIStore((s) => s.setActiveTab)
  if (!spark) return null
  return (
    <>
      <header className="space-y-2">
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight text-foreground">
          <Flame className="h-6 w-6 text-primary" />
          {spark.profileType}
        </h1>
        <p className="text-muted-foreground">
          {spark.active.length > 0
            ? 'These came out strongest, and your brain dump replies now take them into account.'
            : 'No area stood out this time. You can retake the quiz whenever you like.'}
        </p>
      </header>
      {spark.active.map((d) => (
        <Card key={d.key}>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">
              {d.name} <span className="text-xs font-normal text-muted-foreground">{d.score.toFixed(1)} out of 4</span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <p className="text-foreground">{d.strength}</p>
            <p className="text-muted-foreground">{d.guidance}</p>
          </CardContent>
        </Card>
      ))}
      <div className="flex gap-3">
        <Button onClick={() => setActiveTab('brain-dump')}>Start a brain dump</Button>
        <Button variant="ghost" onClick={onRetake}>Retake the quiz</Button>
      </div>
    </>
  )
}
