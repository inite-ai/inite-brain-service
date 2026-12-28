import { HealthPanel } from '../../../../components/admin/HealthPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function HealthPage() {
  await access.page('infra')
  return <HealthPanel />
}
