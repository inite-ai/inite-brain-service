import { PiiInventoryPanel } from '../../../../components/admin/PiiInventoryPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function PiiPage() {
  await access.page('compliance')
  return <PiiInventoryPanel />
}
