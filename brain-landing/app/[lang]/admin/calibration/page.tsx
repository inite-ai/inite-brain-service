import { CalibrationPanel } from '../../../../components/admin/CalibrationPanel'
import { access } from '@/lib/access'

export const dynamic = 'force-dynamic'

export default async function CalibrationPage() {
  await access.page('evals')
  return <CalibrationPanel />
}
