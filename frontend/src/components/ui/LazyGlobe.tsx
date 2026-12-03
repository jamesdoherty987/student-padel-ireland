import { lazy, Suspense, useEffect, useRef, useState } from 'react'

const Globe = lazy(() => import('./Globe').then((m) => ({ default: m.Globe })))

/** Mount the WebGL globe when scrolled near the section (desktop + mobile). */
export function LazyGlobe({ className = '' }: { className?: string }) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const el = hostRef.current
    if (!el) return

    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setReady(true)
          io.disconnect()
        }
      },
      { rootMargin: '160px 0px', threshold: 0.05 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])

  return (
    <div ref={hostRef} className={className} style={{ width: '100%', height: '100%', minHeight: '12rem' }}>
      {ready ? (
        <Suspense fallback={<div className="globe-wrap globe-wrap--static" aria-hidden />}>
          <Globe />
        </Suspense>
      ) : (
        <div className="globe-wrap globe-wrap--static" aria-hidden />
      )}
    </div>
  )
}
