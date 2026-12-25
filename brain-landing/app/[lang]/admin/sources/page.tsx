import { SourcesPanel } from '../../../../components/admin/SourcesPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function SourcesPage() {
  await access.page('ops')
  return <SourcesPanel />
}
