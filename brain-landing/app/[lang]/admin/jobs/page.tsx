import { JobsPanel } from '../../../../components/admin/JobsPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function JobsPage() {
  await access.page('ops')
  return <JobsPanel />
}
