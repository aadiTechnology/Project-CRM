import { Navigate } from 'react-router-dom'

import { LoadingScreen } from '../../components/common/LoadingScreen'
import { homePathForRoles } from '../../layouts/AppLayout/nav'
import { useAuth } from '../../store/auth-context'
import type { ReactNode } from 'react'

export function ProtectedRoute({ children }: { children: ReactNode }) {
  const { status } = useAuth()
  if (status === 'loading') {
    return <LoadingScreen />
  }
  if (status !== 'authenticated') {
    return <Navigate to="/login" replace />
  }
  return children
}

export function GuestRoute({ children }: { children: ReactNode }) {
  const { status, user } = useAuth()
  if (status === 'loading') {
    return <LoadingScreen />
  }
  if (status === 'authenticated') {
    return <Navigate to={homePathForRoles(user?.roles ?? [])} replace />
  }
  return children
}

export function PermissionRoute({
  permission,
  children,
}: {
  permission: string
  children: ReactNode
}) {
  const { status, user } = useAuth()
  if (status === 'loading') {
    return <LoadingScreen />
  }
  if (status !== 'authenticated') {
    return <Navigate to="/login" replace />
  }
  if (!user?.permissions.includes(permission)) {
    // Land on that role's home (e.g. after Super Admin "sign in as") — not Access denied.
    return <Navigate to={homePathForRoles(user?.roles ?? [])} replace />
  }
  return children
}

export function RoleRoute({
  roles,
  children,
}: {
  roles: readonly string[]
  children: ReactNode
}) {
  const { status, user } = useAuth()
  if (status === 'loading') {
    return <LoadingScreen />
  }
  if (status !== 'authenticated') {
    return <Navigate to="/login" replace />
  }
  if (!user?.roles.some((role) => roles.includes(role))) {
    return <Navigate to={homePathForRoles(user?.roles ?? [])} replace />
  }
  return children
}
