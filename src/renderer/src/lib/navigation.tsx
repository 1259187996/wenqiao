import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import { NavigationGuards } from './navigation-guards'
const Context = createContext<NavigationGuards | null>(null)
export function NavigationProvider({ children }: { children: ReactNode }) {
  const guards = useRef(new NavigationGuards()).current
  return <Context.Provider value={guards}>{children}</Context.Provider>
}
export function useNavigation() {
  const guards = useContext(Context)
  if (!guards) throw new Error('NavigationProvider missing')
  return guards
}
export function useUnsavedChanges(dirty: boolean, saving: boolean) {
  const guards = useNavigation()
  useEffect(() => guards.register(() => saving ? false : !dirty || window.confirm('有尚未保存的修改，确定离开吗？')), [guards, dirty, saving])
  useEffect(() => {
    const listener = (event: BeforeUnloadEvent) => { if (dirty || saving) { event.preventDefault(); event.returnValue = '' } }
    window.addEventListener('beforeunload', listener)
    return () => window.removeEventListener('beforeunload', listener)
  }, [dirty, saving])
}
