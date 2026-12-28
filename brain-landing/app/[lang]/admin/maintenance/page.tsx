import { MaintenancePanel } from '../../../../components/admin/MaintenancePanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function MaintenancePage() {
  await access.page('ops')
  return <MaintenancePanel />
}
