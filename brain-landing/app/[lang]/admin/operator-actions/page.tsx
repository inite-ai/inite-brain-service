import { OperatorActionsPanel } from '../../../../components/admin/OperatorActionsPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function OperatorActionsPage() {
  await access.page('ops')
  return <OperatorActionsPanel />
}
