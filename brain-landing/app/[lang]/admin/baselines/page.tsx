import { BaselinesPage } from '../../../../components/admin/BaselinesPage'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function Baselines() {
  await access.page('evals')
  return <BaselinesPage />
}
