import { MigrationsPanel } from '../../../../components/admin/MigrationsPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function MigrationsPage() {
  await access.page('infra')
  return <MigrationsPanel />
}
