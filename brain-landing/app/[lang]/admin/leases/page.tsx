import { LeasesPanel } from '../../../../components/admin/LeasesPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function LeasesPage() {
  await access.page('infra')
  return <LeasesPanel />
}
