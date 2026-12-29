import { MenuRow, type MenuRowProps } from '@artifactshare/ui/menu-row'
import { Link } from 'react-router'

export function AppMenuRow({ to, ...row }: MenuRowProps & { to?: string }) {
  if (to === undefined) return <MenuRow {...row} opensDialog />
  return <MenuRow {...row} link={(props) => <Link to={to} {...props} />} />
}
