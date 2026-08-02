import type { AnchorHTMLAttributes, ReactNode } from 'react'
import {
  Link,
  Redirect,
  Route,
  Router,
  Switch,
  useLocation as useWouterLocation,
  useParams,
  useSearch,
  useSearchParams,
} from 'wouter'
import { useHistoryState } from 'wouter/use-browser-location'

export {
  Link,
  Route,
  Router as BrowserRouter,
  Switch as Routes,
  useParams,
  useSearchParams,
}

export const Navigate = Redirect

export function useNavigate() {
  const [, navigate] = useWouterLocation()
  return navigate
}

export function useLocation() {
  const [pathname] = useWouterLocation()
  const search = useSearch()
  const state = useHistoryState()
  return { pathname, search, state }
}

interface NavLinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'className' | 'href'> {
  to: string
  end?: boolean
  className?: string | ((input: { isActive: boolean }) => string | undefined)
  children?: ReactNode
}

export function NavLink({ to, end = false, className, children, ...props }: NavLinkProps) {
  const { pathname } = useLocation()
  const isActive = end
    ? pathname === to
    : pathname === to || (to !== '/' && pathname.startsWith(`${to}/`))
  const resolvedClassName = typeof className === 'function' ? className({ isActive }) : className
  return (
    <Link to={to} className={resolvedClassName} {...props}>
      {children}
    </Link>
  )
}
