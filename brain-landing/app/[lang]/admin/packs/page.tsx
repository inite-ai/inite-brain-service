import { PacksPanel } from '../../../../components/admin/PacksPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function PacksPage() {
  await access.page('platform')
  return <PacksPanel />
}
