'use client'

/** Navigation on a phone: the two places that matter, and everything else. */
import { useState } from 'react'
import Link from 'next/link'
import { Brain, LogOut, MoreHorizontal, Send, Target } from 'lucide-react'
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { usePilotStore, useUIStore, type ActiveTab } from '@/lib/stores'
import { cn } from '@/lib/utils'
import { navItems } from './sidebar'

const MAIN: { id: ActiveTab; label: string; icon: React.ElementType }[] = [
  { id: 'dashboard', label: 'Next', icon: Target },
  { id: 'brain-dump', label: 'Brain Dump', icon: Brain },
]
const rest = navItems.filter((item) => !MAIN.some((m) => m.id === item.id))
const row = 'flex min-h-12 w-full items-center gap-3 rounded-lg px-3 text-left text-base'

export function BottomBar() {
  const { activeTab, setActiveTab } = useUIStore()
  const signOut = usePilotStore((s) => s.signOut)
  const [open, setOpen] = useState(false)

  const tab = (label: string, Icon: React.ElementType, active: boolean, onClick: () => void) => (
    <button
      key={label}
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'flex min-h-14 flex-1 flex-col items-center justify-center gap-1 text-xs font-medium',
        active ? 'text-primary' : 'text-muted-foreground'
      )}
    >
      <Icon className="h-5 w-5" />
      {label}
    </button>
  )

  return (
    <>
      <nav aria-label="Main" className="flex shrink-0 border-t border-border bg-sidebar md:hidden">
        {MAIN.map((item) =>
          tab(item.label, item.icon, activeTab === item.id, () => setActiveTab(item.id))
        )}
        {tab('More', MoreHorizontal, rest.some((r) => r.id === activeTab), () => setOpen(true))}
      </nav>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" aria-describedby={undefined} className="px-3 pb-6">
          <SheetHeader>
            <SheetTitle>More</SheetTitle>
          </SheetHeader>
          <div>
            {rest.map((item) => (
              <button
                key={item.id}
                className={cn(row, activeTab === item.id && 'bg-sidebar-accent')}
                onClick={() => {
                  setActiveTab(item.id)
                  setOpen(false)
                }}
              >
                <item.icon className="h-5 w-5 text-muted-foreground" />
                {item.label}
              </button>
            ))}
            <Link href="/telegram" className={row}>
              <Send className="h-5 w-5 text-muted-foreground" />
              Telegram
            </Link>
            <button className={row} onClick={() => void signOut()}>
              <LogOut className="h-5 w-5 text-muted-foreground" />
              Sign out
            </button>
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}
