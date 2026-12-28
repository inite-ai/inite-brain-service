import { ActivityPanel } from '../../../../components/admin/ActivityPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function NowPage() {
  await access.page('infra')
  return <ActivityPanel />
}
