import { OverviewGrid } from '../../../../../components/admin/OverviewGrid'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function ExploreOverviewPage() {
  await access.page('ops')
  return <OverviewGrid />
}
