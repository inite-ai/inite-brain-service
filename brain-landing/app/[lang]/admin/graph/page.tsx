import { redirect } from 'next/navigation'
import { normalizeLang } from '../../../../lib/i18n'
import { access } from '@/lib/access'

interface Props {
  params: Promise<{ lang: string }>
}

export default async function LegacyGraphRedirect({ params }: Props) {
  await access.page('dev')
  const { lang: raw } = await params
  redirect(`/${normalizeLang(raw)}/admin/explore/graph`)
}
