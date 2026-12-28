import { GraphExplorer } from '../../../../../components/admin/GraphExplorer'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function ExploreGraphPage() {
  await access.page('dev')
  return (
    <div className="h-[calc(100vh-7rem)] min-h-[600px] -m-2">
      <GraphExplorer />
    </div>
  )
}
