import { CostPanel } from '../../../../components/admin/CostPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function CostPage() {
  await access.page('ops')
  return <CostPanel />
}
