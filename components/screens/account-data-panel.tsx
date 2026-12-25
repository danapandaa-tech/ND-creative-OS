'use client'

/** Settings panel: download everything the account holds, or delete the account. */
import { useState, type FormEvent } from 'react'
import { AlertCircle, Download, Loader2, Trash2 } from 'lucide-react'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** The `name` of every persisted store in lib/stores. */
const BROWSER_STORES = ['ai-generations', 'brain-dump-history', 'buffer-store', 'creator-profile', 'ui-store']
const UNREACHABLE = 'Could not reach the server. Please try again.'

async function errorFrom(res: Response): Promise<string> {
  const data = await res.json().catch(() => null)
  return data?.error ?? `Something went wrong (HTTP ${res.status}). Please try again.`
}

function ErrorText({ children }: { children: string }) {
  return (
    <p role="alert" className="flex items-center gap-2 text-sm text-destructive">
      <AlertCircle className="h-4 w-4 shrink-0" />
      {children}
    </p>
  )
}

export function AccountDataPanel() {
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [open, setOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  async function exportData() {
    setExporting(true)
    setExportError(null)
    try {
      const res = await fetch('/api/pilot/account', { cache: 'no-store' })
      if (!res.ok) {
        setExportError(await errorFrom(res))
        return
      }
      const url = URL.createObjectURL(await res.blob())
      const link = document.createElement('a')
      link.href = url
      link.download = `creator-os-export-${new Date().toISOString().slice(0, 10)}.json`
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    } catch {
      setExportError(UNREACHABLE)
    } finally {
      setExporting(false)
    }
  }

  function changeOpen(next: boolean) {
    if (deleting) return
    setOpen(next)
    setPassword('')
    setDeleteError(null)
  }

  async function deleteAccount(event: FormEvent) {
    event.preventDefault()
    setDeleting(true)
    setDeleteError(null)
    try {
      const res = await fetch('/api/pilot/account', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      })
      if (!res.ok) {
        setDeleteError(await errorFrom(res))
        setDeleting(false)
        return
      }
      for (const name of BROWSER_STORES) localStorage.removeItem(name)
      // A full load, so nothing from the account stays in this tab's memory.
      window.location.assign('/')
    } catch {
      setDeleteError(UNREACHABLE)
      setDeleting(false)
    }
  }

  return (
    <Card className="bg-card border-border">
      <CardHeader>
        <CardTitle>Your data</CardTitle>
        <CardDescription>Download a copy of everything in your account, or delete it for good.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" onClick={exportData} disabled={exporting} className="gap-2">
            {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
            Export my data
          </Button>
          <AlertDialog open={open} onOpenChange={changeOpen}>
            <AlertDialogTrigger asChild>
              <Button variant="outline" className="gap-2 border-destructive/40 text-destructive">
                <Trash2 className="h-4 w-4" />
                Delete my account
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <form onSubmit={deleteAccount} className="space-y-4">
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete your account?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This erases your conversations, projects, saved facts, drafts and scheduled posts, and
                    disconnects your linked accounts. Premium and unused credits are lost. It cannot be undone,
                    so export your data first if you want a copy.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <div className="space-y-2">
                  <Label htmlFor="delete-password">Your password</Label>
                  <Input
                    id="delete-password"
                    type="password"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={deleting}
                  />
                </div>
                {deleteError && <ErrorText>{deleteError}</ErrorText>}
                <AlertDialogFooter>
                  <AlertDialogCancel disabled={deleting}>Keep my account</AlertDialogCancel>
                  <Button type="submit" variant="destructive" disabled={deleting || !password} className="gap-2">
                    {deleting && <Loader2 className="h-4 w-4 animate-spin" />}
                    Delete forever
                  </Button>
                </AlertDialogFooter>
              </form>
            </AlertDialogContent>
          </AlertDialog>
        </div>
        {exportError && <ErrorText>{exportError}</ErrorText>}
        <p className="text-xs text-muted-foreground">
          Payment records are kept by Stripe and are not part of this account.
        </p>
      </CardContent>
    </Card>
  )
}
