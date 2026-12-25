import { ThrottlerPanel } from '../../../../components/admin/ThrottlerPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function ThrottlerPage() {
  await access.page('infra')
  return <ThrottlerPanel />
}
