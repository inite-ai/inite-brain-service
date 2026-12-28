import { redirect } from 'next/navigation'
import { access } from '@/lib/access'

/** /[lang]/app → Search & Ask is the product home. */
export default async function AppHome({
  params,
}: {
  params: Promise<{ lang: string }>
}) {
  await access.page('memory')
  const { lang } = await params
  redirect(`/${lang}/app/search`)
}
