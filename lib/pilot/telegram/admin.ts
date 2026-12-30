import type { Db } from '../db/client.ts'
import * as repo from '../db/repo.ts'

const pattern = /^\/(today|projects|tasks|blocked|progress|resume|done|digest)(?:@\w+)?(?:\s+([\s\S]*))?$/i
export const isAdminCommand = (text: string) => pattern.test(text.trim())
const clean = (value: string) => value.replace(/\s+/g, ' ').slice(0, 110)

type Sender = { chatId: string; senderId: string; privateChat: boolean }

export async function adminReply(db: Db, sender: Sender, text: string): Promise<string> {
  const match = pattern.exec(text.trim())
  if (!match || !sender.privateChat || sender.chatId !== sender.senderId) return 'Private linked chat required.'
  const command = match[1].toLowerCase()
  return db.transaction(async tx => {
    const link = await repo.getActiveLinkByChatId(tx, sender.chatId)
    if (!link || link.telegramUserId !== sender.senderId) return 'Connect your Telegram account in Creator OS first.'
    const user = link.userId
    if (command === 'done') {
      const id = match[2]?.trim()
      if (!id || !/^[a-f0-9-]{36}$/i.test(id)) return 'Use /done followed by the full ID from /tasks.'
      const task = await repo.getAction(tx, user, id)
      if (!task || task.status === 'discarded') return 'Task unavailable.'
      if (task.status === 'done') return 'Already done.'
      if (!await repo.setActionStatus(tx, user, task.id, 'done')) return 'Task unavailable.'
      return 'Done · ' + clean(task.title)
    }
    const projects = await repo.listProjects(tx, user)
    if (command === 'projects') return projects.slice(0, 15).map(p => clean(p.title) + ' · ' + p.status).join('\n') || 'No projects yet.'
    const projectNames = new Map(projects.map(p => [p.id, clean(p.title)]))
    const rows = await tx.prepare(`SELECT a.id, a.title, a.detail, a.project_id, a.status, a.completed_at
      FROM next_actions a WHERE a.user_id=? AND a.status IN ('proposed','accepted','done')
      ORDER BY COALESCE(a.completed_at,a.created_at) DESC, a.id DESC`).all(user) as Array<{
      id:string; title:string; detail:string|null; project_id:string|null; status:string; completed_at:string|null
    }>
    const open = rows.filter(r => r.status !== 'done')
    const blocked = open.filter(r => /^\[Hermes update\] (blocked|awaiting_dana)\b/.test(r.detail ?? ''))
    const finished = rows.filter(r => r.completed_at)
    const label = (r: typeof rows[number]) => (projectNames.get(r.project_id ?? '') ?? 'Inbox') + ' · ' + clean(r.title)
    const show = (r: typeof rows[number]) => label(r) + '\n/done ' + r.id
    const summary = open.length + ' open · ' + blocked.length + ' need attention · ' + finished.length + ' completed'
    if (command === 'tasks') return open.slice(0, 10).map(show).join('\n\n') || 'No open tasks.'
    if (command === 'blocked') return blocked.slice(0, 8).map(r => label(r) + '\n' + clean(r.detail?.split('\n')[1] ?? '')).join('\n\n') || 'No open Hermes blockers.'
    if (command === 'progress') {
      const recent = rows.filter(r => r.completed_at || r.detail?.startsWith('[Hermes update] '))
        .map(r => ({ r, at: r.completed_at ?? r.detail?.split('\n')[0].split(' · ')[1] ?? '' }))
        .sort((a,b) => b.at.localeCompare(a.at))
      return recent.slice(0, 8).map(({r}) => label(r) + '\n' + (r.completed_at ? 'Done · ' + r.completed_at : clean(r.detail ?? ''))).join('\n\n') || 'No updates yet.'
    }
    if (command === 'resume') {
      const task = open.find(r => r.project_id === link.activeProjectId) ?? open[0]
      return task ? 'Resume · ' + show(task) + '\n' + clean(task.detail ?? '') : 'No open tasks.'
    }
    const focus = [...blocked, ...open.filter(r => !blocked.includes(r))].slice(0, 3).map(label)
    if (command === 'today') return ['Suggested focus today', ...focus].join('\n') + (focus.length ? '' : '\nNo open tasks.')
    return [summary, ...focus, ...finished.slice(0, 2).map(r => 'Done · ' + label(r))].join('\n')
  })
}
