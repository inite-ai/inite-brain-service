import { RouterStats } from '../../../../components/admin/RouterStats'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function RouterPage() {
  await access.page('ops')
  return <RouterStats />
}
