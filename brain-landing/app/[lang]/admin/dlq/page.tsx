import { DlqPanel } from '../../../../components/admin/DlqPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function DlqPage() {
  await access.page('compliance')
  return <DlqPanel />
}
