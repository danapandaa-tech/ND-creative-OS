'use client'

/** Every project, newest first, each one tap away from where it was left. */
import { useState } from 'react'
import { ChevronRight, FolderOpen, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { usePilotStore, useUIStore } from '@/lib/stores'

const SHOWN = 4

export function ProjectList() {
  const projects = usePilotStore((s) => s.projects)
  const conversations = usePilotStore((s) => s.conversations)
  const openActions = usePilotStore((s) => s.openActions)
  const refresh = usePilotStore((s) => s.refresh)
  const setActiveTab = useUIStore((s) => s.setActiveTab)
  const [all, setAll] = useState(false)
  const [opening, setOpening] = useState<string | null>(null)

  // Conversations arrive newest first, so the first match is where it was left.
  const items = projects.flatMap((project) => {
    const conversation = conversations.find((c) => c.projectId === project.id)
    return conversation ? [{ project, conversation }] : []
  })

  async function open(conversationId: string) {
    setOpening(conversationId)
    usePilotStore.setState({ lastFinished: null })
    await refresh(conversationId)
    setActiveTab('brain-dump')
  }

  return (
    <Card className="border-border bg-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <FolderOpen className="h-5 w-5 text-primary" />
          Pick up where you left off
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {items.length === 0 && (
          <p className="text-sm text-muted-foreground">Your brain dumps will be listed here.</p>
        )}
        {(all ? items : items.slice(0, SHOWN)).map(({ project, conversation }) => {
          const action = openActions.find((a) => a.projectId === project.id)
          return (
            <button
              key={project.id}
              disabled={opening !== null}
              onClick={() => void open(conversation.id)}
              className="flex min-h-12 w-full items-center gap-3 rounded-lg bg-secondary/50 px-3 py-2 text-left hover:bg-secondary"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-foreground">{project.title}</span>
                <span className="block truncate text-xs text-muted-foreground">
                  {action
                    ? `Next: ${action.title}`
                    : new Date(conversation.lastMessageAt ?? conversation.updatedAt).toLocaleDateString()}
                </span>
              </span>
              {opening === conversation.id ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
              ) : (
                <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
              )}
            </button>
          )
        })}
        {items.length > SHOWN && (
          <Button variant="ghost" className="h-11 w-full md:h-9" onClick={() => setAll(!all)}>
            {all ? 'Show fewer' : `Show all ${items.length}`}
          </Button>
        )}
      </CardContent>
    </Card>
  )
}
