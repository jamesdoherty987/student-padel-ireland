import { useEffect, useRef, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import BrandLogo from '../components/BrandLogo'
import { usePageSeo } from '../hooks/usePageSeo'
import { isNativeApp } from '../native/platform'
import { tournamentApi, type Tournament } from '../services/api'
import {
  formatPerPlayerFee,
  listingStatusBadgeClass,
  listingStatusLabel,
  parseCalendarDate,
} from '../utils/format'
import { FlipWords } from '../components/ui/FlipWords'
import { InfiniteMovingCards } from '../components/ui/InfiniteMovingCards'
import { LazyGlobe } from '../components/ui/LazyGlobe'
import { HERO_VIDEO, LANDING_VIDEO } from '../data/landingImages'
import { setStatusBarForDarkScreen, setStatusBarForLightScreen } from '../native/statusBar'
import './Landing.css'

const CITY_WORDS = ['Dublin', 'Cork', 'Galway', 'Limerick', 'Belfast', 'Waterford']

const CITY_CARDS = [
  { title: 'Dublin', subtitle: 'Student padel' },
  { title: 'Cork', subtitle: 'Student padel' },
  { title: 'Galway', subtitle: 'Student padel' },
  { title: 'Limerick', subtitle: 'Student padel' },
  { title: 'Belfast', subtitle: 'Student padel' },
  { title: 'Waterford', subtitle: 'Student padel' },
]

const STEPS = [
  { n: '1', title: 'Browse events', body: 'Join official SPI tournaments, or use an invite code for a private day.' },
  { n: '2', title: 'Register with a code', body: 'Paste an invite code, or register as a doubles team for open events.' },
  { n: '3', title: 'Play and climb rankings', body: 'Confirmed results update Ireland rankings after your matches.' },
]

const FAQS: { q: string; a: string }[] = [
  {
    q: 'What is Student Padel Ireland?',
    a: 'Student Padel Ireland is the platform for student padel in Ireland - browse official tournaments, join with an invite code, and follow live scores and national rankings.',
  },
  {
    q: 'Where can I play student padel in Ireland?',
    a: 'Official tournaments run across Ireland including Dublin, Cork, Galway, Limerick, Belfast, and Waterford. Check Upcoming events, or join a private day with an invite code.',
  },
  {
    q: 'How do I join a tournament?',
    a: 'Open Tournaments, pick an official event, and register with your partner - or paste an invite code for a private event.',
  },

  {
    q: 'Is Student Padel Ireland only for university students?',
    a: 'It is built for the student padel community in Ireland. Individual events set their own entry rules - check each tournament page for eligibility.',
  },
]

function eventDay(iso: string) {
  const d = parseCalendarDate(iso)
  return {
    day: d.toLocaleDateString('en-IE', { day: 'numeric' }),
    month: d.toLocaleDateString('en-IE', { month: 'short' }),
  }
}

export default function Landing() {
  const [menuOpen, setMenuOpen] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const heroVideoRef = useRef<HTMLVideoElement>(null)
  const featureVideoRef = useRef<HTMLVideoElement>(null)
  const [videoPlaying, setVideoPlaying] = useState(false)
  const [videoMuted, setVideoMuted] = useState(true)
  const [videoFailed, setVideoFailed] = useState(false)

  usePageSeo({ path: '/' })

  useEffect(() => {
    const id = 'spi-faq-jsonld'
    const existing = document.getElementById(id)
    if (existing) existing.remove()
    const script = document.createElement('script')
    script.id = id
    script.type = 'application/ld+json'
    script.text = JSON.stringify({
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: FAQS.map((item) => ({
        '@type': 'Question',
        name: item.q,
        acceptedAnswer: { '@type': 'Answer', text: item.a },
      })),
    })
    document.head.appendChild(script)
    return () => {
      document.getElementById(id)?.remove()
    }
  }, [])

  useEffect(() => {
    if (menuOpen || scrolled) {
      void setStatusBarForLightScreen()
    } else {
      void setStatusBarForDarkScreen()
    }
    return () => {
      void setStatusBarForLightScreen()
    }
  }, [scrolled, menuOpen])

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 16)
    onScroll()
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  useEffect(() => {
    document.body.classList.toggle('mobile-menu-open', menuOpen)
    return () => document.body.classList.remove('mobile-menu-open')
  }, [menuOpen])

  useEffect(() => {
    const onResize = () => {
      if (window.innerWidth > 1024) setMenuOpen(false)
    }
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [menuOpen])

  useEffect(() => {
    const el = heroVideoRef.current
    if (!el) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      el.pause()
      el.removeAttribute('src')
      el.load()
      return
    }

    // iOS/Safari autoplay needs muted + playsInline set in JS as well as attributes
    el.defaultMuted = true
    el.muted = true
    el.playsInline = true
    el.setAttribute('playsinline', '')
    el.setAttribute('webkit-playsinline', '')

    const tryPlay = () => {
      if (el.paused) {
        void el.play().catch(() => {
          /* autoplay can fail; poster remains */
        })
      }
    }

    el.addEventListener('loadeddata', tryPlay)
    el.addEventListener('canplay', tryPlay)
    const onVis = () => {
      if (document.visibilityState === 'visible') tryPlay()
    }
    document.addEventListener('visibilitychange', onVis)
    tryPlay()

    return () => {
      el.removeEventListener('loadeddata', tryPlay)
      el.removeEventListener('canplay', tryPlay)
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [])

  useEffect(() => {
    const el = featureVideoRef.current
    if (!el) return
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (reduced) {
      el.pause()
      setVideoPlaying(false)
      return
    }

    let visible = false
    let mediaAttached = false

    const tryPlay = () => {
      if (!visible || reduced || !mediaAttached) return
      const p = el.play()
      if (p !== undefined) {
        void p
          .then(() => {
            setVideoPlaying(true)
            setVideoFailed(false)
          })
          .catch(() => {
            setVideoPlaying(false)
          })
      }
    }

    const attachMedia = () => {
      if (mediaAttached) return
      mediaAttached = true
      // Defer the ~3.7MB download until the section is near the viewport
      el.src = LANDING_VIDEO.mp4
      el.load()
    }

    const onPlaying = () => setVideoPlaying(true)
    const onPause = () => setVideoPlaying(!el.paused)
    const onError = () => {
      setVideoFailed(true)
      setVideoPlaying(false)
    }

    el.addEventListener('playing', onPlaying)
    el.addEventListener('pause', onPause)
    el.addEventListener('error', onError)
    el.addEventListener('loadeddata', tryPlay)
    el.addEventListener('canplay', tryPlay)

    const io = new IntersectionObserver(
      ([entry]) => {
        if (!entry) return
        visible = entry.isIntersecting
        if (visible) {
          attachMedia()
          tryPlay()
        } else {
          el.pause()
        }
      },
      { rootMargin: '200px 0px', threshold: 0.15 },
    )
    io.observe(el)

    return () => {
      io.disconnect()
      el.removeEventListener('playing', onPlaying)
      el.removeEventListener('pause', onPause)
      el.removeEventListener('error', onError)
      el.removeEventListener('loadeddata', tryPlay)
      el.removeEventListener('canplay', tryPlay)
    }
  }, [])

  const toggleFeatureVideo = () => {
    const el = featureVideoRef.current
    if (!el || videoFailed) return
    if (el.paused) {
      void el.play()
        .then(() => setVideoPlaying(true))
        .catch(() => setVideoPlaying(false))
    } else {
      el.pause()
      setVideoPlaying(false)
    }
  }

  const toggleFeatureMute = () => {
    const el = featureVideoRef.current
    if (!el || videoFailed) return
    const next = !el.muted
    el.muted = next
    setVideoMuted(next)
    if (!next && el.paused) {
      void el.play()
        .then(() => setVideoPlaying(true))
        .catch(() => setVideoPlaying(false))
    }
  }

  const { data: tournaments = [], isLoading, isError, refetch } = useQuery({
    queryKey: ['tournaments', 'upcoming'],
    queryFn: async () => (await tournamentApi.list({ upcoming: true })).data,
  })

  const upcoming = tournaments.slice(0, 6)
  const close = () => setMenuOpen(false)

  // Marketing site is web-only (RootRoute also gates this)
  if (isNativeApp()) {
    return <Navigate to="/login" replace />
  }

  return (
    <div className="landing">
      <header className={`lp-header ${scrolled ? 'is-scrolled' : ''} ${menuOpen ? 'is-menu-open' : ''}`}>
        <div className="lp-header-inner">
          <a href="#top" className="lp-logo" onClick={close}>
            <img src="/images/spi-logo.png" alt="" className="lp-logo-mark" width={54} height={73} />
            <span className="lp-logo-text">Student Padel Ireland</span>
          </a>
          <nav className={`lp-nav ${menuOpen ? 'is-open' : ''}`}>
            <Link to="/tournaments" onClick={close}>
              Tournaments
            </Link>
            <Link to="/community" onClick={close}>
              Friends
            </Link>
            <a href="#how" onClick={close}>
              How it works
            </a>
            <Link to="/rankings" onClick={close}>
              Rankings
            </Link>
            <Link to="/login" onClick={close}>
              Log in
            </Link>
            <Link to="/signup" className="lp-btn lp-btn-solid" onClick={close}>
              Sign up
            </Link>
          </nav>
          <button
            type="button"
            className="lp-menu-btn"
            aria-label={menuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((v) => !v)}
          >
            <i className={`fas ${menuOpen ? 'fa-times' : 'fa-bars'}`} />
          </button>
        </div>
      </header>

      <main id="top">
        <section className="lp-hero">
          <div className="lp-hero-media" aria-hidden>
            <img
              src={HERO_VIDEO.poster}
              alt=""
              className="lp-hero-poster"
              loading="eager"
              fetchPriority="high"
              decoding="sync"
            />
            <video
              ref={heroVideoRef}
              className="lp-hero-video"
              src={HERO_VIDEO.mp4}
              poster={HERO_VIDEO.poster}
              muted
              loop
              playsInline
              autoPlay
              preload="auto"
            />
            <div className="lp-hero-scrim" />
          </div>
          <div className="lp-hero-content">
            <h1>Student Padel Ireland</h1>
            <p className="lp-lead">
              <span className="lp-lead-line">
                Find tournaments in <FlipWords words={CITY_WORDS} duration={2400} className="lp-flip" />
              </span>
            </p>
            <div className="lp-actions">
              <a href="#upcoming" className="lp-btn lp-btn-primary">
                Official tournaments
              </a>
              <Link to="/tournaments" className="lp-btn lp-btn-ghost">
                All events
              </Link>
            </div>
          </div>
        </section>

        <section className="lp-marquee" aria-label="Cities across Ireland">
          <InfiniteMovingCards items={CITY_CARDS} speed="normal" />
        </section>

        <section id="upcoming" className="lp-section">
          <div className="lp-wrap">
            <div className="lp-section-head">
              <div>
                <p className="lp-kicker">This season</p>
                <h2>Official tournaments</h2>
              </div>
              <Link to="/tournaments" className="lp-link">
                View all
              </Link>
            </div>

            {isLoading && (
              <div className="lp-stack">
                {[1, 2, 3].map((i) => (
                  <div key={i} className="skeleton lp-skel" />
                ))}
              </div>
            )}
            {isError && (
              <div className="lp-empty-card">
                <p>Could not load events.</p>
                <button type="button" className="lp-link" onClick={() => void refetch()}>
                  Retry
                </button>
              </div>
            )}
            {!isLoading && !isError && upcoming.length === 0 && (
              <div className="lp-empty-card">
                <p>No upcoming events yet.</p>
                <Link to="/tournaments" className="lp-link">
                  Browse tournaments
                </Link>
              </div>
            )}

            <ul className="lp-stack">
              {upcoming.map((t: Tournament) => {
                const { day, month } = eventDay(t.event_date)
                const capacity = {
                  registeredTeams: t.registered_teams,
                  maxTeams: t.max_teams,
                }
                return (
                  <li key={t.id}>
                    <Link to={`/t/${t.slug}`} className="lp-event">
                      <div className="lp-event-date" aria-hidden>
                        <span>{month}</span>
                        <strong>{day}</strong>
                      </div>
                      <div className="lp-event-body">
                        <h3>{t.name}</h3>
                        <p>
                          {t.location} · {t.venue}
                        </p>
                      </div>
                      <div className="lp-event-side">
                        <span className={`badge ${listingStatusBadgeClass(t.status, capacity)}`}>
                          {listingStatusLabel(t.status, capacity)}
                        </span>
                        <span className="lp-event-fee">
                          {formatPerPlayerFee(t.entry_fee_cents, t.currency, t.play_format)}
                        </span>
                      </div>
                    </Link>
                  </li>
                )
              })}
            </ul>
          </div>
        </section>

        <section id="how" className="lp-section lp-section-muted">
          <div className="lp-wrap">
            <div className="lp-section-head">
              <h2>How it works</h2>
            </div>
            <div className="lp-hover-grid">
              {STEPS.map((step) => (
                <div key={step.n} className="lp-hover-card">
                  <span className="lp-hover-num">{step.n}</span>
                  <strong>{step.title}</strong>
                  <p>{step.body}</p>
                </div>
              ))}
            </div>
            <figure className="lp-shot lp-shot-wide lp-shot-video">
              <video
                ref={featureVideoRef}
                className="lp-feature-video"
                poster={LANDING_VIDEO.poster}
                muted
                loop
                playsInline
                preload="none"
                aria-label="Padel match footage"
                onClick={toggleFeatureVideo}
              />
              {!videoFailed && (
                <>
                  <button
                    type="button"
                    className={`lp-video-play ${videoPlaying ? 'is-playing' : ''}`}
                    onClick={toggleFeatureVideo}
                    aria-label={videoPlaying ? 'Pause video' : 'Play video'}
                  >
                    {videoPlaying ? (
                      <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden>
                        <path d="M6 5h4v14H6V5zm8 0h4v14h-4V5z" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 24 24" width="28" height="28" fill="currentColor" aria-hidden>
                        <path d="M8 5v14l11-7z" />
                      </svg>
                    )}
                  </button>
                  <button
                    type="button"
                    className={`lp-video-mute ${videoMuted ? 'is-muted' : ''}`}
                    onClick={toggleFeatureMute}
                    aria-label={videoMuted ? 'Turn sound on' : 'Mute video'}
                    aria-pressed={!videoMuted}
                  >
                    {videoMuted ? (
                      <>
                        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden>
                          <path d="M16.5 12a4.5 4.5 0 0 0-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51A8.8 8.8 0 0 0 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3 3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06a8.99 8.99 0 0 0 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4 9.91 6.09 12 8.18V4z" />
                        </svg>
                        <span>Tap for sound</span>
                      </>
                    ) : (
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden>
                        <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                      </svg>
                    )}
                  </button>
                </>
              )}
            </figure>
          </div>
        </section>

        <section className="lp-globe-section">
          <div className="lp-wrap lp-split lp-split-globe">
            <div>
              <p className="lp-kicker lp-kicker-light">Ireland</p>
              <h2>Student padel, across the country</h2>
              <p>
                Official and private tournaments, and one Ireland ranking. Dublin, Cork, Galway, Limerick, Belfast and
                Waterford.
              </p>
              <a href="#upcoming" className="lp-btn lp-btn-primary">
                See upcoming events
              </a>
            </div>
            <div className="lp-globe-stage">
              <LazyGlobe />
            </div>
          </div>
        </section>

        <section id="faq" className="lp-section lp-section-muted" aria-labelledby="faq-heading">
          <div className="lp-wrap">
            <div className="lp-section-head">
              <div>
                <p className="lp-kicker">FAQ</p>
                <h2 id="faq-heading">Questions</h2>
              </div>
            </div>
            <div className="lp-faq">
              {FAQS.map((item) => (
                <details key={item.q} className="lp-faq-item">
                  <summary>{item.q}</summary>
                  <p>{item.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-cta">
          <div className="lp-wrap lp-cta-inner">
            <h2>Ready to play?</h2>
            <Link to="/signup" className="lp-btn lp-btn-primary">
              Get started
            </Link>
          </div>
        </section>
      </main>

      <footer className="lp-footer">
        <div className="lp-wrap lp-footer-row">
          <BrandLogo to="/" className="lp-footer-brand" size="sm" />
          <div className="lp-footer-links">
            <Link to="/tournaments">Tournaments</Link>
            <Link to="/community">Friends</Link>
            <Link to="/rankings">Rankings</Link>
            <Link to="/privacy">Privacy</Link>
            <Link to="/terms">Terms</Link>
            <a
              href="https://www.instagram.com/studentpadelireland"
              target="_blank"
              rel="noopener noreferrer"
            >
              Instagram
            </a>
            <a href="mailto:jkdoherty123@gmail.com">Contact</a>
          </div>
        </div>
        <div className="lp-wrap lp-footer-copy">
          © {new Date().getFullYear()} Student Padel Ireland
        </div>
      </footer>
    </div>
  )
}
