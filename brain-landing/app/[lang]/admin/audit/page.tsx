import { AuditLog } from '../../../../components/admin/AuditLog'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function AuditPage() {
  await access.page('ops')
  return <AuditLog />
}
