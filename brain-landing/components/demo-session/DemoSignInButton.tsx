'use client'

import { useAuth } from '../../hooks/useAuth'
import { demoCopy, demoSignInAction } from './demo-copy'

/**
 * «Войти в демо» / «Try the demo»: opens Ana's workspace at Atlântica Group
 * (demo) through `/api/auth/demo`. A form that POSTs, not a link: the door
 * signs nobody in on a GET. Shown only when the deployment offers the demo
 * (DEMO_ENABLED=1, read from /api/auth/me) and the visitor is not already
 * in it.
 */
export function DemoSignInButton({ lang, className }: { lang: string; className?: string }) {
  const auth = useAuth()
  if (auth.loading || !auth.demoEnabled || auth.demo) return null
  return (
    // `contents`: the button, not the form, is the flex item its row lays out.
    <form method="post" action={demoSignInAction(lang)} className="contents">
      <button
        type="submit"
        className={`cursor-pointer ${className ?? ''}`.trim()}
        data-inite-demo-button=""
      >
        {demoCopy(lang).button}
      </button>
    </form>
  )
}
