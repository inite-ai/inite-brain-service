import { ConnectionsPanel } from '../../../../components/admin/ConnectionsPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function ConnectionsPage() {
  await access.page('platform')
  return <ConnectionsPanel />
}
