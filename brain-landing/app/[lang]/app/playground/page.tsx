import { access } from '@/lib/access'
import View from './view'

/** The gate is asked here, on the server; the page itself is the client component beside it. */
export default async function PlaygroundPage() {
  await access.page('playground')
  return <View />
}
