import { redirect } from 'next/navigation'
import { normalizeLang } from '../../../lib/i18n'
import { access } from '@/lib/access'

interface Props {
  params: Promise<{ lang: string }>
}

export default async function AdminIndex({ params }: Props) {
  await access.page('ops')
  const { lang: raw } = await params
  const lang = normalizeLang(raw)
  redirect(`/${lang}/admin/explore/overview`)
}
