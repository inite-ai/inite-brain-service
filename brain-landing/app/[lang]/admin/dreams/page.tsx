import { DreamsPanel } from '../../../../components/admin/DreamsPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function DreamsPage() {
  await access.page('ops')
  return <DreamsPanel />
}
